/**
 * Turns the user's submit gestures into one `submitted` report each, then watches whether the
 * submitted form goes away (the in-page half of main's login-success decision).
 */
import {
  isSameBrowserPasswordForm,
  SAME_DOCUMENT_SETTLE_MS
} from '../../../shared/browser/passwords/browser-password-form-match'
import type {
  BrowserPasswordFormSummary,
  BrowserPasswordGuestCapture,
  BrowserPasswordGuestFormChange,
  BrowserPasswordGuestSubmitted,
  BrowserPasswordSubmitSource
} from '../../../shared/browser/passwords/browser-passwords-types'
import { PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS } from './browser-password-guest-channels'
import type { BrowserPasswordGuestPort } from './browser-password-guest-port'
import {
  fieldRoleOf,
  inputFromEvent,
  isRenderedElement,
  passwordFormSummary,
  type BrowserPasswordFormScanner,
  type ScannedPasswordForm
} from './browser-password-form-scan'

export type BrowserPasswordSubmitTracker = {
  onSubmit: (event: Event) => void
  onKeyDown: (event: KeyboardEvent) => void
  onClick: (event: Event) => void
  checkFormGone: () => void
  isPinStep: (form: ScannedPasswordForm) => boolean
}

type SubmitTrackerContext = {
  port: BrowserPasswordGuestPort
  scanner: BrowserPasswordFormScanner
  captureOf: (form: ScannedPasswordForm) => BrowserPasswordGuestCapture
  /** Sends any pending `typed` first, so main sees captures in the order the user made them. */
  flushTyped: () => void
}

const SUBMIT_CONTROL_SELECTOR =
  'button, input[type="submit"], input[type="button"], input[type="image"], [role="button"]'
const SUBMIT_WORDS_PATTERN =
  /sign.?in|log.?in|login|continue|next|submit|sign.?up|register|create|save|update|change/i
// Why: a click on a submit button also fires `submit`, and Enter fires the default button's click.
const SAME_GESTURE_MS = 1000

// A masked PIN can be a second factor. A PIN used as the original password still counts.
function followsWithPin(
  form: BrowserPasswordFormSummary,
  submitted: BrowserPasswordFormSummary
): boolean {
  return (
    form.passwordFieldName === 'pin' &&
    submitted.passwordFieldName !== 'pin' &&
    (!form.usernameFieldName || form.formSignature === submitted.formSignature)
  )
}

function sameLogin(
  form: BrowserPasswordFormSummary,
  submitted: BrowserPasswordFormSummary
): boolean {
  // A second password box can turn a login into a change form, but a signup is distinct.
  if (
    (form.kind === 'login' && submitted.kind === 'signup') ||
    (form.kind === 'signup' && submitted.kind === 'login')
  ) {
    return false
  }
  if (followsWithPin(form, submitted)) {
    return false
  }
  if (isSameBrowserPasswordForm(form, submitted)) {
    return true
  }
  // A script can rebuild an anonymous form without preserving any DOM identity.
  return (
    !form.action &&
    !submitted.action &&
    !form.passwordFieldName &&
    !submitted.passwordFieldName &&
    form.usernameFieldName === submitted.usernameFieldName
  )
}

function submitControlText(control: Element): string {
  const value = control instanceof HTMLInputElement ? control.value : ''
  return [
    control instanceof HTMLInputElement ? '' : (control.textContent ?? '').slice(0, 100),
    value,
    control.getAttribute('aria-label') ?? '',
    control.id,
    control.getAttribute('name') ?? ''
  ].join(' ')
}

function findSubmitControl(event: Event): Element | null {
  for (const node of event.composedPath()) {
    if (node instanceof Element && node.matches(SUBMIT_CONTROL_SELECTOR)) {
      return SUBMIT_WORDS_PATTERN.test(submitControlText(node)) ? node : null
    }
  }
  return null
}

function hasTypedValue(capture: BrowserPasswordGuestCapture): boolean {
  return capture.username !== null || capture.password !== null || capture.newPassword !== null
}

export function createBrowserPasswordSubmitTracker(
  context: SubmitTrackerContext
): BrowserPasswordSubmitTracker {
  let lastGesture: { signature: string; values: string; at: number } | null = null
  let watched: {
    submitted: BrowserPasswordFormSummary
    fields: HTMLInputElement[]
    siblings: Set<string>
    gone: boolean
  } | null = null
  let stopTimer: ReturnType<typeof setTimeout> | undefined

  const checkFormGone = (settled = false): void => {
    if (!watched) {
      return
    }
    const { submitted, fields, siblings, gone } = watched
    const visible = fields.some((field) => field.isConnected && isRenderedElement(field))
    const candidates =
      (!visible || siblings.size > 0) && context.scanner.hasAnyInput()
        ? context.scanner.visiblePasswordForms()
        : []
    if (siblings.size > 0) {
      const present = new Set(candidates.map((candidate) => candidate.formSignature))
      for (const signature of siblings) {
        if (!present.has(signature)) {
          siblings.delete(signature)
        }
      }
    }
    if (visible && !gone && !settled) {
      return
    }
    const returned =
      visible ||
      candidates.some(
        (candidate) => !siblings.has(candidate.formSignature) && sameLogin(candidate, submitted)
      )
    if (!returned && !settled) {
      watched.gone = true
      return
    }
    const payload: BrowserPasswordGuestFormChange = { formSignature: submitted.formSignature }
    const signal = returned ? 'formReturned' : 'formGone'
    context.port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS[signal], payload)
    clearTimeout(stopTimer)
    watched = null
  }

  const watchSubmission = (form: ScannedPasswordForm): void => {
    const forms = context.scanner.visiblePasswordForms()
    const submitted =
      forms.find((candidate) => candidate.formSignature === form.signature) ??
      passwordFormSummary(form, 'comparison')
    const { parsed } = form
    const fields = [parsed.username, parsed.password, parsed.newPassword, parsed.confirmPassword]
      .filter((field) => field !== null)
      .map((field) => field.element)
    const siblings = new Set(
      forms
        .filter((other) => other.formSignature !== form.signature && sameLogin(other, submitted))
        .map((other) => other.formSignature)
    )
    watched = { submitted, fields, siblings, gone: false }
    clearTimeout(stopTimer)
    stopTimer = setTimeout(() => checkFormGone(true), SAME_DOCUMENT_SETTLE_MS)
  }

  const isPinStep = (form: ScannedPasswordForm): boolean =>
    watched !== null && followsWithPin(passwordFormSummary(form, 'comparison'), watched.submitted)

  const report = (form: ScannedPasswordForm, source: BrowserPasswordSubmitSource): void => {
    context.flushTyped()
    if (isPinStep(form)) {
      return
    }
    const capture = context.captureOf(form)
    if (!hasTypedValue(capture)) {
      return
    }
    const values = JSON.stringify([capture.username, capture.password, capture.newPassword])
    const now = Date.now()
    if (
      lastGesture?.signature === form.signature &&
      lastGesture.values === values &&
      now - lastGesture.at < SAME_GESTURE_MS
    ) {
      return
    }
    lastGesture = { signature: form.signature, values, at: now }
    const payload: BrowserPasswordGuestSubmitted = { ...capture, source }
    context.port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.submitted, payload)
    if (capture.password || capture.newPassword) {
      watchSubmission(form)
    }
  }

  return {
    onSubmit(event) {
      const target = event.composedPath()[0]
      if (event.isTrusted && target instanceof HTMLFormElement) {
        const form = context.scanner.scanFormOf(target)
        if (form) {
          report(form, 'submit')
        }
      }
    },
    onKeyDown(event) {
      if (!event.isTrusted || event.key !== 'Enter' || event.isComposing) {
        return
      }
      const input = inputFromEvent(event)
      const form = input ? context.scanner.scanFormOf(input) : null
      if (input && form && fieldRoleOf(form, input)) {
        report(form, 'enter')
      }
    },
    onClick(event) {
      const control = event.isTrusted ? findSubmitControl(event) : null
      const form = control ? context.scanner.scanFormOf(control) : null
      if (form) {
        report(form, 'button')
      }
    },
    isPinStep,
    checkFormGone: () => checkFormGone()
  }
}
