/**
 * The in-page half of an agent login. No field has the user's focus, so this picks the visible
 * sign-in form itself, then fills it through the same checks as a picker fill (visible, topmost,
 * editable, same account) and, if asked, submits it with Orca's own submit report.
 */
import type {
  BrowserPasswordAgentFillOutcome,
  BrowserPasswordAgentFillRequest,
  BrowserPasswordAgentFillResult
} from '../../../shared/browser/passwords/browser-password-agent-login'
import {
  applyBrowserPasswordFill,
  type BrowserPasswordFillContext
} from './browser-password-field-fill'
import {
  isRenderedElement,
  type BrowserPasswordFormScanner,
  type DomPasswordField,
  type ScannedPasswordForm
} from './browser-password-form-scan'

export type BrowserPasswordAgentFillContext = {
  scanner: BrowserPasswordFormScanner
  recordFilledValue: BrowserPasswordFillContext['recordFilledValue']
  /** Sends Orca's own `submitted` report, so main's login tracker judges this attempt. */
  reportSubmitted: (form: ScannedPasswordForm) => void
}

const AGENT_FIELD_TOKEN = 'agent-login'
const SUBMIT_CONTROL_SELECTOR =
  'button[type="submit"], input[type="submit"], input[type="image"], button:not([type])'
const LOOSE_CONTROL_SELECTOR = 'button, input[type="button"], [role="button"]'
const SUBMIT_WORDS_PATTERN = /sign.?in|log.?in|login|continue|next|submit/i
const PAGE_TEXT_LIMIT = 5000
const CAPTCHA_FRAME_PATTERN =
  /recaptcha|hcaptcha|turnstile|challenges\.cloudflare\.com|arkoselabs|funcaptcha|captcha/i
const CAPTCHA_SELECTOR = '.g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]'
const CODE_FIELD_PATTERN =
  /one.?time|otp|totp|2fa|mfa|two.?factor|verification.?code|security.?code|sms.?code|passcode/i
const CHALLENGE_TEXT_PATTERN =
  /verify (?:it'?s|that it'?s) you|new device|unrecognized device|verification code|two.?factor|2-step|enter the code|we sent (?:a|you a) code|captcha|are you a robot|not a robot/i
/** A passkey or security key screen; beside a password field it is only another way to sign in. */
const PASSKEY_TEXT_PATTERN = /passkey|security key/i

export function isBrowserPasswordAgentFillRequest(
  value: unknown
): value is BrowserPasswordAgentFillRequest {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const candidate: Record<string, unknown> = { ...value }
  return (
    typeof candidate.requestId === 'string' &&
    typeof candidate.password === 'string' &&
    typeof candidate.submit === 'boolean' &&
    (candidate.username === null || typeof candidate.username === 'string')
  )
}

function isShown(field: DomPasswordField | null): field is DomPasswordField {
  return field !== null && field.element.isConnected && isRenderedElement(field.element)
}

/** The sign-in form an agent login fills: a visible login form first, else a username-only step. */
export function pickAgentLoginForm(
  forms: readonly ScannedPasswordForm[]
): ScannedPasswordForm | null {
  const login = forms.find((form) => form.parsed.kind === 'login' && isShown(form.parsed.password))
  if (login) {
    return login
  }
  return (
    forms.find((form) => form.parsed.kind === 'username-only' && isShown(form.parsed.username)) ??
    null
  )
}

/** True when the page shows a one-time-code, CAPTCHA, passkey or new-device screen. */
export function pageShowsLoginChallenge(doc: Document): boolean {
  let passwordShown = false
  for (const input of Array.from(doc.querySelectorAll('input'))) {
    if (!isRenderedElement(input)) {
      continue
    }
    // A password field named like a code (a bank's "passcode") is still the password.
    const isPassword = input.type === 'password'
    passwordShown ||= isPassword
    const autocomplete = input.getAttribute('autocomplete') ?? ''
    const names = `${input.name} ${input.id} ${input.getAttribute('aria-label') ?? ''}`
    if (/one-time-code/i.test(autocomplete) || (!isPassword && CODE_FIELD_PATTERN.test(names))) {
      return true
    }
  }
  for (const frame of Array.from(doc.querySelectorAll('iframe'))) {
    if (CAPTCHA_FRAME_PATTERN.test(frame.src) && isRenderedElement(frame)) {
      return true
    }
  }
  if (Array.from(doc.querySelectorAll(CAPTCHA_SELECTOR)).some(isRenderedElement)) {
    return true
  }
  const text = (doc.body?.innerText ?? '').slice(0, PAGE_TEXT_LIMIT)
  return CHALLENGE_TEXT_PATTERN.test(text) || (!passwordShown && PASSKEY_TEXT_PATTERN.test(text))
}

function submitControlOf(form: ScannedPasswordForm): HTMLElement | null {
  const root = form.root
  const strict = Array.from(root.querySelectorAll<HTMLElement>(SUBMIT_CONTROL_SELECTOR)).find(
    (control) => isRenderedElement(control) && !control.hasAttribute('disabled')
  )
  if (strict) {
    return strict
  }
  return (
    Array.from(root.querySelectorAll<HTMLElement>(LOOSE_CONTROL_SELECTOR)).find((control) => {
      const text = `${control.textContent ?? ''} ${control instanceof HTMLInputElement ? control.value : ''} ${control.getAttribute('aria-label') ?? ''}`
      return (
        isRenderedElement(control) &&
        !control.hasAttribute('disabled') &&
        SUBMIT_WORDS_PATTERN.test(text.slice(0, 200))
      )
    }) ?? null
  )
}

function submitForm(form: ScannedPasswordForm): boolean {
  const control = submitControlOf(form)
  if (control) {
    control.click()
    return true
  }
  if (form.root instanceof HTMLFormElement) {
    form.root.requestSubmit()
    return true
  }
  return false
}

export function applyBrowserPasswordAgentFill(
  request: BrowserPasswordAgentFillRequest,
  context: BrowserPasswordAgentFillContext
): BrowserPasswordAgentFillResult {
  const answer = (
    outcome: BrowserPasswordAgentFillOutcome,
    submitted = false
  ): BrowserPasswordAgentFillResult => ({ requestId: request.requestId, outcome, submitted })
  const form = pickAgentLoginForm(context.scanner.scan())
  // Why before filling: a code or CAPTCHA screen needs a person, and filling beside it helps no one.
  if (pageShowsLoginChallenge(document)) {
    return answer('challenge')
  }
  if (!form) {
    return answer('no-form')
  }
  const target = form.parsed.password?.element ?? form.parsed.username?.element ?? null
  if (!target) {
    return answer('no-form')
  }
  const written = new Set<HTMLInputElement>()
  const result = applyBrowserPasswordFill(
    {
      requestId: request.requestId,
      fieldToken: AGENT_FIELD_TOKEN,
      username: request.username,
      password: request.password
    },
    {
      scanner: context.scanner,
      resolveField: (token) => (token === AGENT_FIELD_TOKEN ? target : null),
      recordFilledValue: (input, value) => {
        written.add(input)
        context.recordFilledValue(input, value)
      }
    }
  )
  if (!result.ok) {
    return answer(result.reason ?? 'field-gone')
  }
  const passwordInput = form.parsed.password?.element
  const outcome: BrowserPasswordAgentFillOutcome =
    passwordInput && written.has(passwordInput)
      ? 'filled'
      : written.size > 0
        ? 'filled-username'
        : 'no-form'
  if (outcome === 'no-form' || !request.submit) {
    return answer(outcome)
  }
  // Why rescan: the fill ran page handlers that may have rebuilt the form.
  const current = target.isConnected ? context.scanner.scanFormOf(target) : null
  if (!current) {
    // The values are in the page already; report them as filled so main keeps the page guarded.
    return answer(outcome)
  }
  context.reportSubmitted(current)
  return answer(outcome, submitForm(current))
}
