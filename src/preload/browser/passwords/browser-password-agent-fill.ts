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
import { agentSubmitActionOf, isDisabledControl } from './browser-password-agent-submit'
import {
  isRenderedElement,
  type BrowserPasswordFormScanner,
  type DomPasswordField,
  type ScannedPasswordForm
} from './browser-password-form-scan'

export type BrowserPasswordAgentFillContext = {
  scanner: BrowserPasswordFormScanner
  recordFilledValue: BrowserPasswordFillContext['recordFilledValue']
  /**
   * Sends Orca's own `submitted` report, so main's login tracker judges this attempt, then runs
   * `submit`; the `submit` event that dispatches is not reported again as the user's.
   */
  reportSubmitted: (form: ScannedPasswordForm, submit: () => void) => void
}

const AGENT_FIELD_TOKEN = 'agent-login'
const PAGE_TEXT_LIMIT = 5000
const TEXT_NODE_SCAN_LIMIT = 5000
const SHADOW_ROOT_SCAN_LIMIT = 100
const CAPTCHA_FRAME_PATTERN =
  /recaptcha|hcaptcha|turnstile|challenges\.cloudflare\.com|arkoselabs|funcaptcha|captcha/i
const CAPTCHA_SELECTOR = '.g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]'
/**
 * What an invisible reCAPTCHA or hCaptcha leaves on a normal page (the v3 badge, an invisible
 * widget, a CAPTCHA bound to the submit button). It asks the user nothing.
 */
const INVISIBLE_CAPTCHA_SELECTOR = '.grecaptcha-badge, [data-size="invisible"]'
const INVISIBLE_CAPTCHA_FRAME_PATTERN = /[?&#]size=invisible\b|frame=checkbox-invisible/i
const CODE_FIELD_PATTERN =
  /one.?time|otp|totp|2fa|mfa|two.?factor|verification.?code|security.?code|sms.?code|passcode|captcha/i
const CHALLENGE_TEXT_PATTERN =
  /verify (?:it'?s|that it'?s) you|new device|unrecognized device|verification code|two.?factor|2-step|enter the code|we sent (?:a|you a) code|captcha|are you a robot|not a robot/i
/** The disclosure line pages with an invisible CAPTCHA must show; it is not a challenge. */
const CAPTCHA_DISCLOSURE_PATTERN = /protected by (?:re|h)captcha/gi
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

function isEditable(input: HTMLInputElement): boolean {
  return !isDisabledControl(input) && !input.readOnly
}

/** Why editable too: a read-only copy of a login form earlier in the page must not win the pick. */
function isFillable(field: DomPasswordField | null): field is DomPasswordField {
  return isShown(field) && isEditable(field.element)
}

/** The sign-in form an agent login fills: a visible login form first, else a username-only step. */
export function pickAgentLoginForm(
  forms: readonly ScannedPasswordForm[]
): ScannedPasswordForm | null {
  const login = forms.find(
    (form) => form.parsed.kind === 'login' && isFillable(form.parsed.password)
  )
  if (login) {
    return login
  }
  return (
    forms.find(
      (form) => form.parsed.kind === 'username-only' && isFillable(form.parsed.username)
    ) ?? null
  )
}

/** The document and the open shadow roots under it, so a web component's fields count too. */
function openRootsOf(doc: Document): (Document | ShadowRoot)[] {
  const roots: (Document | ShadowRoot)[] = [doc]
  for (let index = 0; index < roots.length; index += 1) {
    const walker = doc.createTreeWalker(roots[index], NodeFilter.SHOW_ELEMENT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const shadow = node instanceof Element ? node.shadowRoot : null
      if (shadow) {
        // Why a cap: the scan runs on every agent login and probe, and a page can nest without end.
        if (roots.length >= SHADOW_ROOT_SCAN_LIMIT) {
          return roots
        }
        roots.push(shadow)
      }
    }
  }
  return roots
}

function isInvisibleCaptcha(element: Element): boolean {
  return (
    element.closest(INVISIBLE_CAPTCHA_SELECTOR) !== null ||
    element.matches('button, input, [role="button"]')
  )
}

function showsCaptchaFrame(frame: HTMLIFrameElement): boolean {
  return (
    CAPTCHA_FRAME_PATTERN.test(frame.src) &&
    !INVISIBLE_CAPTCHA_FRAME_PATTERN.test(frame.src) &&
    !isInvisibleCaptcha(frame) &&
    isRenderedElement(frame)
  )
}

/**
 * The page's words a person reads as instructions: rendered text outside links, CAPTCHA disclosures
 * dropped. Why without links: a "Two-factor help" link names another page, not what this page asks.
 * Why node by node: cutting a link's words out of the page text also cut the same words where the
 * page shows them, even when the link itself was hidden.
 */
function challengeTextOf(doc: Document): string {
  if (!doc.body) {
    return ''
  }
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
  const parts: string[] = []
  let node = walker.nextNode()
  for (let scanned = 0; node && scanned < TEXT_NODE_SCAN_LIMIT; scanned += 1) {
    const parent = node.parentElement
    if (parent && !parent.closest('a') && isRenderedElement(parent)) {
      parts.push(node.nodeValue ?? '')
    }
    node = walker.nextNode()
  }
  const text = parts.join(' ').replace(/\s+/g, ' ')
  return text.replace(CAPTCHA_DISCLOSURE_PATTERN, ' ').slice(0, PAGE_TEXT_LIMIT)
}

/**
 * True when the page shows a one-time-code, CAPTCHA, passkey or new-device screen.
 * `knownPasswords` are fields the page has shown as password fields, so a show-password toggle
 * that made one plain text does not turn it into a code field.
 */
export function pageShowsLoginChallenge(
  doc: Document,
  knownPasswords: ReadonlySet<HTMLInputElement> = new Set()
): boolean {
  const roots = openRootsOf(doc)
  let passwordShown = false
  for (const input of roots.flatMap((root) => Array.from(root.querySelectorAll('input')))) {
    if (input.type === 'hidden' || !isRenderedElement(input)) {
      continue
    }
    const autocomplete = input.getAttribute('autocomplete') ?? ''
    // A password field named like a code (a bank's "passcode") is still the password.
    const isPassword =
      input.type === 'password' ||
      knownPasswords.has(input) ||
      /\b(?:current|new)-password\b/i.test(autocomplete)
    passwordShown ||= isPassword && isEditable(input)
    const names = `${input.name} ${input.id} ${input.getAttribute('aria-label') ?? ''}`
    if (/one-time-code/i.test(autocomplete) || (!isPassword && CODE_FIELD_PATTERN.test(names))) {
      return true
    }
  }
  const frames = roots.flatMap((root) => Array.from(root.querySelectorAll('iframe')))
  if (frames.some(showsCaptchaFrame)) {
    return true
  }
  const widgets = roots.flatMap((root) => Array.from(root.querySelectorAll(CAPTCHA_SELECTOR)))
  if (widgets.some((widget) => !isInvisibleCaptcha(widget) && isRenderedElement(widget))) {
    return true
  }
  // Why words only without a fillable password: a sign-in form's help links and footers name
  // two-factor and CAPTCHA, and Google's "Verify it's you" asks for the password itself.
  if (passwordShown) {
    return false
  }
  const text = challengeTextOf(doc)
  return CHALLENGE_TEXT_PATTERN.test(text) || PASSKEY_TEXT_PATTERN.test(text)
}

export function applyBrowserPasswordAgentFill(
  request: BrowserPasswordAgentFillRequest,
  context: BrowserPasswordAgentFillContext
): BrowserPasswordAgentFillResult {
  const answer = (
    outcome: BrowserPasswordAgentFillOutcome,
    submitted = false
  ): BrowserPasswordAgentFillResult => ({ requestId: request.requestId, outcome, submitted })
  const forms = context.scanner.scan()
  const form = pickAgentLoginForm(forms)
  const knownPasswords = new Set(
    forms
      .flatMap(({ parsed }) => [parsed.password, parsed.newPassword, parsed.confirmPassword])
      .filter((field) => field !== null)
      .map((field) => field.element)
  )
  // Why before filling: a code or CAPTCHA screen needs a person, and filling beside it helps no one.
  if (pageShowsLoginChallenge(document, knownPasswords)) {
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
  const submit = agentSubmitActionOf(current)
  if (!submit) {
    return answer(outcome)
  }
  // Why the report goes first: the page's submit handlers may clear the fields it reads.
  context.reportSubmitted(current, submit)
  return answer(outcome, true)
}
