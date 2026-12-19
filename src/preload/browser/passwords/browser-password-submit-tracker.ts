/**
 * Turns the user's submit gestures into one `submitted` report each, then watches whether the
 * submitted form goes away (the in-page half of main's login-success decision).
 */
import type {
  BrowserPasswordFormSummary,
  BrowserPasswordGuestCapture,
  BrowserPasswordGuestFormGone,
  BrowserPasswordGuestSubmitted,
  BrowserPasswordSubmitSource
} from '../../../shared/browser/passwords/browser-passwords-types'
import { isSameForm } from '../../../shared/browser/passwords/browser-password-same-form'
import { PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS } from './browser-password-guest-channels'
import type { BrowserPasswordGuestPort } from './browser-password-guest-port'
import {
  fieldRoleOf,
  formRootOf,
  inputFromEvent,
  isRenderedElement,
  type BrowserPasswordFormRoot,
  type BrowserPasswordFormScanner,
  type ScannedPasswordForm
} from './browser-password-form-scan'

export type BrowserPasswordSubmitTracker = {
  onSubmit: (event: Event) => void
  onKeyDown: (event: KeyboardEvent) => void
  onClick: (event: Event) => void
  /** Called after DOM mutations settle while a submitted form is being watched. */
  checkFormGone: () => void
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
// Why: pages often swap the form for a spinner while they check the password and show it again
// on a refusal, so it must stay gone this long after the submit. Main gives a next document 2.5 s
// to show the form again; at half of main's 6 s same-document window the report is still in time.
const SUBMITTED_FORM_SETTLE_MS = 3000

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

/** The submitted form left the page, or none of its fields is rendered any more. */
function isOffScreen(root: BrowserPasswordFormRoot, fields: readonly HTMLInputElement[]): boolean {
  const rootGone = root instanceof HTMLFormElement && !root.isConnected
  // Why not `disabled`: many forms disable their fields while the login request runs.
  return rootGone || fields.every((field) => !field.isConnected || !isRenderedElement(field))
}

export function createBrowserPasswordSubmitTracker(
  context: SubmitTrackerContext
): BrowserPasswordSubmitTracker {
  let lastGesture: { signature: string; values: string; at: number } | null = null
  let watched: {
    root: BrowserPasswordFormRoot
    summary: BrowserPasswordFormSummary
    fields: HTMLInputElement[]
    submittedAt: number
  } | null = null
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  const stopSettling = (): void => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer)
      settleTimer = null
    }
  }
  // Only a visible copy counts: a page that signed in may keep a hidden one.
  const showsFormAgain = (summary: BrowserPasswordFormSummary): boolean =>
    context.scanner.scan().some((form) => {
      const password = form.parsed.password ?? form.parsed.newPassword
      return password?.visible === true && isSameForm(context.scanner.summaryOf(form), summary)
    })
  const reportGoneIfSettled = (): void => {
    settleTimer = null
    const form = watched
    if (!form || !isOffScreen(form.root, form.fields)) {
      return
    }
    watched = null
    // The page asks for the same login again: the sign-in failed, so main must not offer a save.
    if (!showsFormAgain(form.summary)) {
      const payload: BrowserPasswordGuestFormGone = { formSignature: form.summary.formSignature }
      context.port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.formGone, payload)
    }
  }

  const report = (form: ScannedPasswordForm, source: BrowserPasswordSubmitSource): void => {
    context.flushTyped()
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
    const { parsed } = form
    stopSettling()
    watched = {
      root: form.root,
      summary: context.scanner.summaryOf(form),
      fields: [parsed.username, parsed.password, parsed.newPassword, parsed.confirmPassword]
        .filter((field) => field !== null)
        .map((field) => field.element),
      submittedAt: Date.now()
    }
  }

  const reportRoot = (root: BrowserPasswordFormRoot, source: BrowserPasswordSubmitSource): void => {
    const form = context.scanner.scan().find((candidate) => candidate.root === root)
    if (form) {
      report(form, source)
    }
  }

  return {
    onSubmit(event) {
      const target = event.composedPath()[0]
      if (event.isTrusted && target instanceof HTMLFormElement) {
        reportRoot(formRootOf(target), 'submit')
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
      if (control) {
        reportRoot(formRootOf(control), 'button')
      }
    },
    checkFormGone() {
      if (!watched) {
        return
      }
      if (!isOffScreen(watched.root, watched.fields)) {
        stopSettling()
        return
      }
      settleTimer ??= setTimeout(
        reportGoneIfSettled,
        watched.submittedAt + SUBMITTED_FORM_SETTLE_MS - Date.now()
      )
    }
  }
}
