import { NextResponse } from "next/server";

const HUBSPOT_PORTAL_ID = "45909301";
const HUBSPOT_FORM_ID = "345ea5aa-a700-41ca-a9b0-f86fac97fc6f";
const HUBSPOT_SUBMIT_URL = `https://api.hsforms.com/submissions/v3/integration/submit/${HUBSPOT_PORTAL_ID}/${HUBSPOT_FORM_ID}`;

type HubSpotField = {
  name: string;
  value: string;
};

type HubSpotPayload = {
  fields?: HubSpotField[];
  context?: {
    hutk?: string;
    pageUri?: string;
    pageName?: string;
  };
  captchaResponse?: string;
  captchaUnavailable?: boolean;
};

type CaptchaVerification = {
  success?: boolean;
  score?: number;
};

const RECAPTCHA_VERIFY_URL = "https://www.google.com/recaptcha/api/siteverify";

function failed(error: string, status: number, failureReason: "captcha_failed" | "api_error" | "validation") {
  return NextResponse.json({ ok: false, error, failureReason }, { status });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as HubSpotPayload;

    const fields = (body.fields || []).filter(
      (field) => field?.name && typeof field.value === "string" && field.value.trim(),
    );

    const submitted = new Set(fields.map((field) => field.name));
    const requiredFields = ["full_name", "email", "phone", "company", "no_of_workstations_required", "preferred_location"];
    if (requiredFields.some((field) => !submitted.has(field))) {
      return failed("Please complete the required fields and try again.", 400, "validation");
    }

    let captchaVerified = false;
    if (body.captchaResponse) {
      const secret = process.env.RECAPTCHA_SECRET_KEY;
      if (!secret) {
        console.warn("Lead received with a CAPTCHA token but no RECAPTCHA_SECRET_KEY; submitting as unverified.");
      } else {
        const captchaBody = new URLSearchParams({ secret, response: body.captchaResponse });
        const captchaResponse = await fetch(RECAPTCHA_VERIFY_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: captchaBody,
          cache: "no-store",
        });
        const captcha = (await captchaResponse.json()) as CaptchaVerification;
        if (!captcha.success || typeof captcha.score !== "number" || captcha.score < 0.3) {
          console.warn("Lead rejected because reCAPTCHA verification failed.");
          return failed("We couldn't verify your submission. Please try again.", 400, "captcha_failed");
        }
        captchaVerified = true;
      }
    } else {
      console.warn(`Lead received without a CAPTCHA token (${body.captchaUnavailable ? "client CAPTCHA unavailable" : "token missing"}); submitting as unverified.`);
    }

    const hubspotResponse = await fetch(HUBSPOT_SUBMIT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        submittedAt: Date.now(),
        fields,
        context: body.context,
      }),
      cache: "no-store",
    });

    const rawText = await hubspotResponse.text();
    let hubspotJson: Record<string, unknown> | null = null;

    if (rawText) {
      try {
        hubspotJson = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        hubspotJson = null;
      }
    }

    if (!hubspotResponse.ok) {
      const errorMessage =
        typeof hubspotJson?.message === "string"
          ? hubspotJson.message
          : "HubSpot rejected the submission. Please verify the form fields in HubSpot.";

      // Keep lead values out of logs; HubSpot's response identifies the failed rule.
      console.error("HubSpot lead submission rejected", {
        status: hubspotResponse.status,
        message: errorMessage,
        details: JSON.stringify(hubspotJson ?? rawText),
      });

      return NextResponse.json(
        { ok: false, error: errorMessage, details: hubspotJson ?? rawText, failureReason: "api_error" },
        { status: hubspotResponse.status },
      );
    }

    console.info("Lead submitted to HubSpot", { captchaVerified });

    return NextResponse.json({
      ok: true,
      captchaVerified,
      redirectUri:
        typeof hubspotJson?.redirectUri === "string" ? hubspotJson.redirectUri : null,
    });
  } catch {
    return failed("We couldn't send your request. Please call us instead.", 500, "api_error");
  }
}
