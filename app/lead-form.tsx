"use client";

import type { FormEvent } from "react";
import { useEffect, useRef, useState } from "react";

const RECAPTCHA_SITE_KEY = process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY;

type Location = { name: string; detail: string; seats: string; price: string; image: string };
type TrackingValues = Record<string, string>;
type CustomerData = Partial<{ email: string; phone_number: string; first_name: string; last_name: string }>;
type MetaCustomerData = Partial<{ em: string; ph: string; fn: string; ln: string }>;

declare global {
  interface Window {
    dataLayer?: unknown[];
    fbq?: (...args: unknown[]) => void;
    oaiq?: (...args: unknown[]) => void;
    trackOpenAILead?: () => void;
    grecaptcha?: {
      ready: (callback: () => void) => void;
      execute: (siteKey: string, options: { action: string }) => Promise<string>;
    };
  }
}

function getCookies() {
  return document.cookie.split(";").reduce<Record<string, string>>((result, item) => {
    const separator = item.indexOf("=");
    if (separator === -1) return result;
    result[item.slice(0, separator).trim()] = decodeURIComponent(item.slice(separator + 1));
    return result;
  }, {});
}

function readTrackingValues() {
  const names = ["gclid", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];
  const params = new URLSearchParams(window.location.search);
  const cookies = getCookies();
  const values: TrackingValues = {};
  names.forEach((name) => {
    const queryValue = params.get(name);
    values[name] = queryValue || cookies[name] || "";
    if (queryValue) document.cookie = `${name}=${encodeURIComponent(queryValue)};max-age=7776000;path=/;SameSite=Lax`;
  });
  return values;
}

function buildCustomerData(formData: FormData) {
  const email = String(formData.get("email") || "").trim().toLowerCase();
  const phoneNumber = String(formData.get("phone") || "").replace(/[\s()-]/g, "").replace(/\D/g, "");
  const [firstName = "", ...lastName] = String(formData.get("full_name") || "").trim().split(/\s+/).filter(Boolean);
  const googleCustomerData: CustomerData = {};
  const metaCustomerData: MetaCustomerData = {};
  if (email) { googleCustomerData.email = email; metaCustomerData.em = email; }
  if (phoneNumber) { googleCustomerData.phone_number = phoneNumber; metaCustomerData.ph = phoneNumber; }
  if (firstName) { googleCustomerData.first_name = firstName; metaCustomerData.fn = firstName; }
  if (lastName.length) { googleCustomerData.last_name = lastName.join(" "); metaCustomerData.ln = lastName.join(" "); }
  return { googleCustomerData, metaCustomerData };
}

export default function LeadForm({ locations }: { locations: readonly Location[] }) {
  const [step, setStep] = useState<1 | 2>(1);
  const [status, setStatus] = useState<"idle" | "submitting" | "submitted" | "error">("idle");
  const [error, setError] = useState("");
  const [stepOneErrors, setStepOneErrors] = useState<Record<string, string>>({});
  const [hydrated, setHydrated] = useState(false);
  const [showContactFallback, setShowContactFallback] = useState(false);
  const trackingRef = useRef<TrackingValues>({});
  const captchaScriptRef = useRef<Promise<void> | null>(null);
  const stepTwoTrackedRef = useRef(false);

  useEffect(() => {
    trackingRef.current = readTrackingValues();
    const frame = window.requestAnimationFrame(() => setHydrated(true));
    return () => window.cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    const restoreCompletedSubmission = (event: PageTransitionEvent) => {
      if (event.persisted) setStatus((current) => current === "submitting" ? "submitted" : current);
    };
    window.addEventListener("pageshow", restoreCompletedSubmission);
    return () => window.removeEventListener("pageshow", restoreCompletedSubmission);
  }, []);
  useEffect(() => {
    if (!RECAPTCHA_SITE_KEY) return;
    if (document.getElementById("recaptcha-script")) {
      captchaScriptRef.current = Promise.resolve();
      return;
    }
    const script = document.createElement("script");
    script.id = "recaptcha-script";
    script.src = `https://www.google.com/recaptcha/api.js?render=${encodeURIComponent(RECAPTCHA_SITE_KEY)}`;
    script.async = true;
    script.defer = true;
    captchaScriptRef.current = new Promise<void>((resolve, reject) => {
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("CAPTCHA_UNAVAILABLE"));
    });
    document.head.appendChild(script);
  }, []);

  function pushFailure(failureReason: "captcha_failed" | "api_error" | "network" | "validation") {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({
      event: "form_submission_failed",
      form_name: "lease_lead_form",
      formType: "offices_lp",
      failure_reason: failureReason,
    });
  }

  function advanceForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const errors: Record<string, string> = {};
    if (!String(formData.get("no_of_workstations_required") || "").trim()) errors.no_of_workstations_required = "Select your team size.";
    if (!String(formData.get("preferred_location") || "").trim()) errors.preferred_location = "Select your preferred location.";
    if (Object.keys(errors).length) {
      setStepOneErrors(errors); setStatus("error"); setError(""); setShowContactFallback(false); pushFailure("validation");
      const firstInvalid = event.currentTarget.querySelector<HTMLElement>(`[name="${Object.keys(errors)[0]}"]`);
      firstInvalid?.focus(); firstInvalid?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    setStepOneErrors({}); setStatus("idle"); setError(""); setShowContactFallback(false); setStep(2);
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event: "form_step_complete", form_name: "lease_lead_form", step: 1 });
  }

  useEffect(() => {
    if (step !== 2 || stepTwoTrackedRef.current) return;
    stepTwoTrackedRef.current = true;
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event: "form_step2_view", form_name: "lease_lead_form" });
  }, [step]);

  async function getCaptchaToken(): Promise<string | null> {
    if (!RECAPTCHA_SITE_KEY || !captchaScriptRef.current) return null;
    try {
      await captchaScriptRef.current;
      if (!window.grecaptcha) return null;
      await new Promise<void>((resolve) => window.grecaptcha?.ready(resolve));
      return await window.grecaptcha.execute(RECAPTCHA_SITE_KEY, { action: "lead" });
    } catch {
      return null;
    }
  }

  async function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(""); setShowContactFallback(false);
    const formData = new FormData(event.currentTarget);
    const requiredFields = ["full_name", "email", "phone", "company"];
    if (requiredFields.some((name) => !String(formData.get(name) || "").trim())) {
      setStatus("error"); setError("Please complete the required fields and try again."); pushFailure("validation"); return;
    }
    const fieldNames = ["full_name", "email", "phone", "company", "no_of_workstations_required", "preferred_location", "message", "gclid", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];
    const cookies = getCookies();
    const payload = { fields: fieldNames.map((name) => ({ name, value: String(formData.get(name) || trackingRef.current[name] || "") })).filter((field) => field.value), context: { hutk: cookies.hubspotutk, pageUri: window.location.href, pageName: document.title } };
    try {
      setStatus("submitting");
      const captchaResponse = await getCaptchaToken();
      const response = await fetch("/api/lead", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, captchaResponse, captchaUnavailable: !captchaResponse }) });
      const result = (await response.json()) as { ok?: boolean; error?: string; failureReason?: "captcha_failed" | "api_error" | "network" | "validation" };
      if (!response.ok || !result.ok) {
        const error = new Error(result.error || "We couldn't send your request. Please call us instead.");
        error.name = result.failureReason || "api_error";
        throw error;
      }
      setStatus("submitted");
      const { googleCustomerData, metaCustomerData } = buildCustomerData(formData);
      window.dataLayer = window.dataLayer || [];
      let redirected = false;
      const redirect = () => {
        if (redirected) return;
        redirected = true;
        window.location.assign("https://aihp.in/thankyou");
      };
      const fallbackRedirect = window.setTimeout(redirect, 2_000);
      window.dataLayer.push({
        event: "generate_lead",
        form_name: "lease_lead_form",
        preferred_location: formData.get("preferred_location") || "",
        ...googleCustomerData,
        eventCallback: () => { window.clearTimeout(fallbackRedirect); redirect(); },
        eventTimeout: 2_000,
      });
      if (Object.keys(metaCustomerData).length) window.fbq?.("set", "userData", metaCustomerData);
      window.fbq?.("track", "Lead");
      window.trackOpenAILead?.();
    } catch (submissionError) {
      setStatus("error");
      setShowContactFallback(true);
      const failureReason = submissionError instanceof TypeError ? "network" : submissionError instanceof Error && ["captcha_failed", "api_error", "network", "validation"].includes(submissionError.name) ? submissionError.name as "captcha_failed" | "api_error" | "network" | "validation" : "api_error";
      pushFailure(failureReason);
      setError(submissionError instanceof Error ? submissionError.message : "We couldn't send your request. Please call us instead.");
    }
  }

  return <aside className="lead-panel" id="quote-form" aria-label="Request an AIHP office plan">
    <p className="panel-kicker">Your 60-day move-in plan</p><h2>Tell us what you need.</h2><p>Our team will contact you within 24 hours with a tailored office solution.</p>
    <form method="post" noValidate onSubmit={step === 1 ? advanceForm : submitForm}>
      <div className="form-step" hidden={step !== 1}><p className="step-label">Step 1 of 2 - tell us your office brief</p><div className="form-grid brief-form-grid">
        <label className={`form-field${stepOneErrors.no_of_workstations_required ? " has-error" : ""}`}>Seats needed<span className="select-wrap"><select name="no_of_workstations_required" defaultValue="" aria-invalid={Boolean(stepOneErrors.no_of_workstations_required)} aria-describedby={stepOneErrors.no_of_workstations_required ? "team-size-error" : undefined} onChange={() => setStepOneErrors((errors) => { const rest = { ...errors }; delete rest.no_of_workstations_required; return rest; })}><option value="" disabled>Select team size</option><option value="20 to 30">20 to 30</option><option value="31 to 50">31 to 50</option><option value="51 to 75">51 to 75</option><option value="76 to 100">76 to 100</option><option value="101+">101+</option></select></span>{stepOneErrors.no_of_workstations_required && <span id="team-size-error" className="field-error">{stepOneErrors.no_of_workstations_required}</span>}</label>
        <label className={`form-field${stepOneErrors.preferred_location ? " has-error" : ""}`}>Preferred location<span className="select-wrap"><select name="preferred_location" defaultValue="" aria-invalid={Boolean(stepOneErrors.preferred_location)} aria-describedby={stepOneErrors.preferred_location ? "location-error" : undefined} onChange={() => setStepOneErrors((errors) => { const rest = { ...errors }; delete rest.preferred_location; return rest; })}><option value="" disabled>Select a corridor</option>{locations.map((location) => <option key={location.name} value={location.name}>{location.name}</option>)}</select></span>{stepOneErrors.preferred_location && <span id="location-error" className="field-error">{stepOneErrors.preferred_location}</span>}</label>
      </div><button type="submit" className="primary-button" disabled={!hydrated}>Next</button></div>
      <div className="form-step" hidden={step !== 2}><p className="step-label">Last step - where should we send it?</p><div className="form-grid contact-grid"><label>Full name<input name="full_name" required autoComplete="name" placeholder="Your name" /></label><label>Email<input type="email" name="email" required autoComplete="email" placeholder="name@company.com" /></label><label>Phone number<input type="tel" name="phone" required autoComplete="tel" placeholder="+91 98765 43210" /></label><label>Company<input name="company" required autoComplete="organization" placeholder="Company name" /></label></div><label className="notes-label">Anything else?<input name="message" placeholder="Move-in date, specification or other needs" /></label>{error && <p className="form-error" role="alert">{error}</p>}<button type="submit" className="primary-button" disabled={!hydrated || status === "submitting" || status === "submitted"}>{status === "submitting" ? "Sending..." : status === "submitted" ? "Request sent" : "Send my requirements"}</button><button type="button" className="back-button" onClick={() => { setError(""); setStatus("idle"); setShowContactFallback(false); setStep(1); }}>Back</button>{showContactFallback && <p className="form-contact-fallback">The form is temporarily unavailable. Call <a href="tel:+917303060067">+91 73030 60067</a> or <a href="https://wa.me/917303060067" target="_blank" rel="noreferrer">message us on WhatsApp</a>.</p>}</div>
    </form><p className="panel-locations">Udyog Vihar · NH8 · Sector 32 · Golf Course Extension Road</p>
  </aside>;
}
