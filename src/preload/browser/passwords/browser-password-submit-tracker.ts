/**
 * Turns the user's submit gestures into one `submitted` report each, then watches whether the
 * submitted form goes away (the in-page half of main's login-success decision).
 */
import type {
  BrowserPasswordGuestCapture,
  BrowserPasswordGuestFormGone,
  BrowserPasswordGuestFormReturned,
  BrowserPasswordGuestSubmitted,
  BrowserPasswordSubmitSource as SubmitSource
} from '../../../shared/browser/passwords/browser-passwords-types'
import { BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS } from '../../../shared/browser/passwords/browser-password-same-form'
import { PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS } from './browser-password-guest-channels'
import type { BrowserPasswordGuestPort } from './browser-password-guest-port'
import {
  fieldRoleOf,
  formRootOf,
  inputFromEvent,
  type BrowserPasswordFormRoot,
  type BrowserPasswordFormScanner,
  type ScannedPasswordForm
} from './browser-password-form-scan'
import {
  hasMatchingVisiblePasswordForm,
  isWatchedFormOffScreen,
  isWatchedFieldEdit,
  matchesWatchedForm,
  snapshotWatchedForm,
  type WatchedFormSnapshot
} from './browser-password-form-match'

export type BrowserPasswordSubmitTracker = {
  onEdit: (input: HTMLInputElement) => void
  onSubmit: (event: Event) => void
  onNavigate: (event: NavigateEvent) => void
  onKeyDown: (event: KeyboardEvent) => void
  onClick: (event: Event) => void
  /** Called after DOM mutations settle while a submitted form is being watched. */
  checkFormGone: () => void
  /** Cancels any pending settle timer (e.g. when the page is hidden for bfcache/unload). */
  reset: () => void
}

type SubmitTrackerContext = {
  port: BrowserPasswordGuestPort
  scanner: BrowserPasswordFormScanner
  captureOf: (form: ScannedPasswordForm) => BrowserPasswordGuestCapture
  /** Sends any pending `typed` first, so main sees captures in the order the user made them. */
  flushTyped: () => void
  /** Discovers any newly attached shadow roots before a synchronous settle scan. */
  prepareScan?: () => void
}

const SUBMIT_CONTROL_SELECTOR =
  'button, input[type="submit"], input[type="button"], input[type="image"], [role="button"]'
const SUBMIT_WORDS_PATTERN =
  /sign.?in|log.?in|login|continue|next|submit|sign.?up|register|create|save|update|change/i
// Why: a click on a submit button also fires `submit`, and Enter fires the default button's click.
const SAME_GESTURE_MS = 1000
// Wait long enough for a same-page spinner to reject and re-render the form while leaving
// headroom inside main's 6s window (even under 1s background tab timer throttling).
const SAME_DOCUMENT_SUBMIT_SETTLE_MS = 3000
const SAME_DOCUMENT_GONE_SETTLE_MS = 2500
const SAME_DOCUMENT_MAX_SETTLE_MS = 4500
// Keep watching passively (no timer) after provisional formGone so slow rejections retract the offer.
const SAME_DOCUMENT_RETRACTION_MS = 10_000

type WatchedSubmission = {
  snapshot: WatchedFormSnapshot
  submittedAt: number
  goneAt: number | null
  reportedGone: boolean
  settleTimer: ReturnType<typeof setTimeout> | null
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

function hasSecretValue(capture: BrowserPasswordGuestCapture): boolean {
  return capture.password !== null || capture.newPassword !== null
}

export function createBrowserPasswordSubmitTracker(
  context: SubmitTrackerContext
): BrowserPasswordSubmitTracker {
  let lastGesture: { signature: string; values: string; at: number } | null = null
  let watched: WatchedSubmission | null = null
  let passwordStep: string | undefined
  let pendingLeave: AbortController | undefined

  const clearWatched = (): void => {
    if (watched?.settleTimer !== null && watched?.settleTimer !== undefined) {
      clearTimeout(watched.settleTimer)
    }
    watched = null
  }

  const reportFormReturned = (
    entry: WatchedSubmission,
    channel: 'formReturned' | 'formEdited' = 'formReturned'
  ): void => {
    clearWatched()
    lastGesture = null
    const payload: BrowserPasswordGuestFormReturned = {
      formSignature: entry.snapshot.summary.formSignature
    }
    context.port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS[channel], payload)
  }

  const sendFormGone = (entry: WatchedSubmission): void => {
    entry.reportedGone = true
    const payload: BrowserPasswordGuestFormGone = {
      formSignature: entry.snapshot.summary.formSignature
    }
    context.port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.formGone, payload)
  }

  const finishSettle = (): void => {
    const current = watched
    if (!current || current.reportedGone) {
      return
    }
    current.settleTimer = null
    context.prepareScan?.()
    if (
      !isWatchedFormOffScreen(current.snapshot) ||
      hasMatchingVisiblePasswordForm(context.scanner, current.snapshot)
    ) {
      reportFormReturned(current)
      return
    }
    sendFormGone(current)
  }

  const scheduleSettle = (entry: WatchedSubmission): void => {
    if (entry.settleTimer !== null || entry.goneAt === null || entry.reportedGone) {
      return
    }
    const targetAt = Math.min(
      Math.max(
        entry.submittedAt + SAME_DOCUMENT_SUBMIT_SETTLE_MS,
        entry.goneAt + SAME_DOCUMENT_GONE_SETTLE_MS
      ),
      entry.submittedAt + SAME_DOCUMENT_MAX_SETTLE_MS
    )
    const delay = targetAt - performance.now()
    if (delay <= 0) {
      sendFormGone(entry)
      return
    }
    entry.settleTimer = setTimeout(finishSettle, delay)
  }

  const report = (form: ScannedPasswordForm, source: SubmitSource): void => {
    context.flushTyped()
    const capture = context.captureOf(form)
    if (
      !capture.username &&
      (!hasSecretValue(capture) || (source === 'navigate' && form.signature !== passwordStep))
    ) {
      return
    }
    const values = JSON.stringify([capture.username, capture.password, capture.newPassword])
    const now = performance.now()
    if (
      lastGesture?.signature === form.signature &&
      lastGesture.values === values &&
      now - lastGesture.at < SAME_GESTURE_MS
    ) {
      return
    }
    if (
      watched?.reportedGone &&
      hasSecretValue(capture) &&
      now - watched.submittedAt < SAME_DOCUMENT_RETRACTION_MS &&
      (matchesWatchedForm(context.scanner, form, watched.snapshot) ||
        !isWatchedFormOffScreen(watched.snapshot) ||
        hasMatchingVisiblePasswordForm(context.scanner, watched.snapshot))
    ) {
      // A fast retry or return of the previous form before the 500ms DOM check retracts its offer.
      reportFormReturned(watched)
    }
    lastGesture = { signature: form.signature, values, at: now }
    const payload: BrowserPasswordGuestSubmitted = { ...capture, source }
    context.port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.submitted, payload)
    if (!hasSecretValue(capture) || source === 'navigate') {
      return
    }
    passwordStep = form.parsed.username ? undefined : form.signature
    clearWatched()
    watched = {
      snapshot: snapshotWatchedForm(form, context.scanner.summaryOf(form)),
      submittedAt: now,
      goneAt: null,
      reportedGone: false,
      settleTimer: null
    }
  }

  const reportRoot = (root: BrowserPasswordFormRoot, source: SubmitSource): void => {
    const form = context.scanner.scan().find((candidate) => candidate.root === root)
    if (form) {
      report(form, source)
    }
  }

  return {
    onEdit(input) {
      lastGesture = null
      if (watched && performance.now() - watched.submittedAt >= SAME_DOCUMENT_RETRACTION_MS) {
        clearWatched()
      } else if (watched && isWatchedFieldEdit(context.scanner, input, watched.snapshot)) {
        reportFormReturned(watched, 'formEdited')
      }
    },
    onSubmit(event) {
      const target = event.composedPath()[0]
      if (event.isTrusted && target instanceof HTMLFormElement) {
        reportRoot(formRootOf(target), 'submit')
      }
    },
    onNavigate(event) {
      // Native form.submit() skips the submit event. A redirect or link has no source form.
      if (!event.isTrusted || event.destination.sameDocument) {
        return
      }
      pendingLeave?.abort()
      lastGesture = null
      if (watched) {
        // The page can redirect before the latest edit reaches the login tracker.
        context.flushTyped()
      }
      const source = event.sourceElement
      const submitter = source instanceof HTMLButtonElement || source instanceof HTMLInputElement
      // A different account on a retry needs evidence the second form really left the page.
      const retry = pendingLeave && watched && submitter ? source.form : null
      pendingLeave = new AbortController()
      const form = source instanceof HTMLFormElement ? source : retry
      if (form) {
        const root = formRootOf(form)
        const entry = window.navigation?.currentEntry
        const signal = AbortSignal.any([event.signal, pendingLeave.signal])
        window.addEventListener(
          'beforeunload',
          (leaving) => {
            if (leaving.isTrusted && window.navigation?.currentEntry === entry) {
              reportRoot(root, 'navigate')
            }
          },
          { capture: true, once: true, signal }
        )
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
      const elapsed = performance.now() - watched.submittedAt
      if (watched.reportedGone) {
        if (elapsed >= SAME_DOCUMENT_RETRACTION_MS) {
          clearWatched()
          return
        }
        if (
          !isWatchedFormOffScreen(watched.snapshot) ||
          hasMatchingVisiblePasswordForm(context.scanner, watched.snapshot)
        ) {
          reportFormReturned(watched)
        }
        return
      }
      if (watched.settleTimer === null && elapsed >= BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS) {
        clearWatched()
        return
      }
      if (!isWatchedFormOffScreen(watched.snapshot)) {
        if (watched.goneAt !== null) {
          reportFormReturned(watched)
        }
        return
      }
      if (hasMatchingVisiblePasswordForm(context.scanner, watched.snapshot)) {
        reportFormReturned(watched)
        return
      }
      if (watched.goneAt === null) {
        watched.goneAt = performance.now()
      }
      scheduleSettle(watched)
    },
    reset() {
      passwordStep = undefined
      lastGesture = null
      clearWatched()
    }
  }
}
