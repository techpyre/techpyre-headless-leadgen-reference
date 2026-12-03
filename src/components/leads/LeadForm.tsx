"use client";

import { useId, useState, type FormEvent } from "react";
import { CircleCheck, Lock, Send, Timer } from "lucide-react";
import type { LeadFormErrors, LeadFormValues, LeadPayload } from "@/types/lead";
import type { RoiSnapshot } from "@/types/roi";
import { normalizeVatNumber, validateLeadForm } from "@/lib/validation";
import { useSandbox } from "@/components/sandbox/SandboxProvider";

const EMPTY_VALUES: LeadFormValues = {
  fullName: "",
  role: "",
  company: "",
  email: "",
  vatNumber: "",
  privacyConsent: false,
};

const CONFIRMATION_TARGET_MS = 40;

interface Confirmation {
  id: string;
  ms: number;
  crmDown: boolean;
  backend: string;
}

interface TextFieldProps {
  name: Exclude<keyof LeadFormValues, "privacyConsent">;
  label: string;
  type?: "text" | "email";
  autoComplete: string;
  placeholder?: string;
  inputMode?: "text" | "email" | "numeric";
  values: LeadFormValues;
  errors: LeadFormErrors;
  onChange: (name: keyof LeadFormValues, value: string) => void;
}

function TextField({ name, label, type = "text", autoComplete, placeholder, inputMode, values, errors, onChange }: TextFieldProps) {
  const id = useId();
  const error = errors[name];
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-ink">
        {label}
      </label>
      <input
        id={id}
        name={name}
        type={type}
        required
        autoComplete={autoComplete}
        inputMode={inputMode}
        placeholder={placeholder}
        value={values[name]}
        onChange={(event) => onChange(name, event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className="field-input mt-1.5 placeholder:text-faint"
      />
      {error ? (
        <p id={`${id}-error`} className="mt-1 text-sm text-bad">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function LeadForm({ roiSnapshot }: { roiSnapshot: RoiSnapshot }) {
  const { enqueue, crmDown, backend, ready } = useSandbox();
  const [values, setValues] = useState<LeadFormValues>(EMPTY_VALUES);
  const [errors, setErrors] = useState<LeadFormErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const consentId = useId();

  const handleChange = (name: keyof LeadFormValues, value: string | boolean) => {
    setValues((previous) => ({ ...previous, [name]: value }));
    if (errors[name]) {
      setErrors((previous) => {
        const next = { ...previous };
        delete next[name];
        return next;
      });
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const startedAt = performance.now();
    const validation = validateLeadForm(values);
    setErrors(validation);
    const firstInvalid = Object.keys(validation)[0];
    if (firstInvalid) {
      event.currentTarget.querySelector<HTMLElement>(`[name="${firstInvalid}"]`)?.focus();
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    const now = new Date().toISOString();
    const payload: LeadPayload = {
      idempotencyKey: crypto.randomUUID(),
      submittedAt: now,
      source: "kinetix-x400-feasibility-form",
      contact: {
        fullName: values.fullName.trim(),
        role: values.role.trim(),
        company: values.company.trim(),
        email: values.email.trim().toLowerCase(),
        vatNumber: normalizeVatNumber(values.vatNumber),
      },
      consent: { privacy: true, acceptedAt: now },
      roi: roiSnapshot,
    };

    try {
      const { record, confirmationMs } = await enqueue(payload, startedAt);
      setConfirmation({ id: record.id, ms: confirmationMs, crmDown, backend: backend ?? "memory" });
      setValues(EMPTY_VALUES);
    } catch (error) {
      setSubmitError(
        `Non è stato possibile salvare la richiesta in locale (${error instanceof Error ? error.message : "errore sconosciuto"}). Riprova.`,
      );
    } finally {
      setSubmitting(false);
    }
  };

  const fillExample = () => {
    setErrors({});
    setValues({
      fullName: "Giulia Ferrari",
      role: "Responsabile Qualità",
      company: "Officine Meccaniche Esempio S.p.A.",
      email: "g.ferrari@officine-esempio.it",
      vatNumber: "00743110157",
      privacyConsent: true,
    });
  };

  return (
    <div id="studio-fattibilita" className="flex h-full flex-col rounded-lg border border-line bg-paper p-4 sm:p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-lg font-semibold text-ink">Studio di fattibilità</h3>
          <p className="mt-1 text-[15px] text-muted">Gratuito. Allega il tuo calcolo ROI, risposta in 2 giorni lavorativi.</p>
        </div>
        <button type="button" onClick={fillExample} className="-mr-1 -mt-1 min-h-11 shrink-0 px-1 text-sm text-muted underline underline-offset-4 hover:text-ink">
          Compila esempio
        </button>
      </div>

      <form onSubmit={handleSubmit} noValidate className="mt-5 grid gap-4 sm:grid-cols-2">
        <TextField name="fullName" label="Nome e cognome" autoComplete="name" values={values} errors={errors} onChange={handleChange} />
        <TextField name="role" label="Ruolo" autoComplete="organization-title" placeholder="es. Resp. Produzione" values={values} errors={errors} onChange={handleChange} />
        <TextField name="company" label="Azienda" autoComplete="organization" values={values} errors={errors} onChange={handleChange} />
        <TextField name="email" label="Email aziendale" type="email" inputMode="email" autoComplete="email" placeholder="nome@azienda.it" values={values} errors={errors} onChange={handleChange} />
        <div className="sm:col-span-2">
          <TextField name="vatNumber" label="Partita IVA" inputMode="numeric" autoComplete="off" placeholder="es. 00743110157" values={values} errors={errors} onChange={handleChange} />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor={consentId} className="flex min-h-11 cursor-pointer items-start gap-3 text-sm leading-relaxed text-muted">
            <input
              id={consentId}
              name="privacyConsent"
              type="checkbox"
              required
              checked={values.privacyConsent}
              onChange={(event) => handleChange("privacyConsent", event.target.checked)}
              aria-invalid={errors.privacyConsent ? true : undefined}
              aria-describedby={errors.privacyConsent ? `${consentId}-error` : undefined}
              className="mt-0.5 h-5 w-5 shrink-0"
            />
            <span>Acconsento al trattamento dei dati per essere ricontattato. Demo: nessun invio a CRM reali.</span>
          </label>
          {errors.privacyConsent ? (
            <p id={`${consentId}-error`} className="mt-1 text-sm text-bad">
              {errors.privacyConsent}
            </p>
          ) : null}
        </div>
        <div className="sm:col-span-2">
          <button type="submit" disabled={submitting || !ready} aria-busy={submitting} className="btn-primary w-full">
            <Send className="h-4 w-4" aria-hidden="true" />
            {!ready ? "Preparazione…" : submitting ? "Invio in corso…" : "Richiedi studio di fattibilità"}
          </button>
          <p className="mt-2 flex items-center gap-1.5 text-xs text-faint">
            <Lock className="h-3 w-3 shrink-0" aria-hidden="true" /> Firmata HMAC e salvata nel browser prima dell&apos;invio.
          </p>
        </div>
      </form>

      <div aria-live="polite" className="mt-4">
        {confirmation ? (
          <div className="rounded-md border border-ok/30 bg-ok/5 p-4">
            <p className="flex items-center gap-2 text-[15px] font-semibold text-ok">
              <CircleCheck className="h-4 w-4" aria-hidden="true" /> Richiesta ricevuta
            </p>
            <p className="mt-1 text-sm text-muted">
              {confirmation.crmDown
                ? "CRM offline: la richiesta è al sicuro e partirà appena torna disponibile."
                : "Confermata dopo il salvataggio locale; la consegna al CRM prosegue in background."}
            </p>
            <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-faint">
              <span className="inline-flex items-center gap-1">
                <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                <span className={confirmation.ms < CONFIRMATION_TARGET_MS ? "text-ok" : "text-warn"}>
                  {confirmation.ms.toFixed(2)} ms
                </span>{" "}
                (obiettivo &lt; {CONFIRMATION_TARGET_MS} ms)
              </span>
              <span>outbox: {confirmation.backend}</span>
              <span>id {confirmation.id.slice(0, 8)}</span>
            </p>
          </div>
        ) : submitError ? (
          <p role="alert" className="rounded-md border border-bad/30 bg-bad/5 p-4 text-sm text-bad">{submitError}</p>
        ) : null}
      </div>
    </div>
  );
}
