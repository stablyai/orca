/**
 * Turns the user's submit gestures into one `submitted` report each, then watches whether the
 * submitted form goes away (the in-page half of main's login-success decision).
 */
import type {
  BrowserPasswordGuestCapture,
  BrowserPasswordGuestFormGone,
  BrowserPasswordGuestFormReturned,
  BrowserPasswordGuestSubmitted,
  BrowserPasswordSubmitSource
} from '../../../shared/browser/passwords/browser-passwords-types'
import {
  BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS,
  BROWSER_PASSWORD_RETRACTION_MS,
  samePasswordInput,
  webEndpoint
} from '../../../shared/browser/passwords/browser-password-same-form'
import { credentialFieldKind } from './browser-password-field-rules'
import { PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS } from './browser-password-guest-channels'
import type { BrowserPasswordGuestPort } from './browser-password-guest-port'
import {
  fieldRoleOf,
  formRootOf,
  inputFromEvent,
  type BrowserPasswordFormRoot,
  type BrowserPasswordFormScanner,
  type DomPasswordField,
  type ScannedPasswordForm
} from './browser-password-form-scan'
import {
  hasMatchingVisiblePasswordForm,
  isWatchedFormOffScreen,
  matchesWatchedForm,
  snapshotWatchedForm,
  type WatchedFormSnapshot
} from './browser-password-form-match'

type BrowserPasswordSubmitEditState = 'edited' | 'restored' | null

export type BrowserPasswordSubmitTracker = {
  editedSubmission: (input: HTMLInputElement, value: string) => BrowserPasswordSubmitEditState
  watchStateFor: (input: HTMLInputElement) => { hasActiveWatch: boolean; watchesField: boolean }
  onSubmit: (event: SubmitEvent) => void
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
  onSubmitted: (form: ScannedPasswordForm, payload: BrowserPasswordGuestSubmitted) => void
  /** Called when an edited watched submission is discarded so departure still vetoes main's attempt. */
  onEditedDiscarded: (reason: 'sticky' | 'retry') => void
  /** Sends any pending `typed` first, so main sees captures in the order the user made them. */
  flushTyped: () => void
  onNavigate: () => void
  reportNavigationInput: (
    event: NavigateEvent,
    pending?: BrowserPasswordGuestCapture,
    watchedEdited?: boolean
  ) => void
  /** Discovers any newly attached shadow roots before a synchronous settle scan. */
  prepareScan?: () => void
}

const OVERRIDES = '[formaction],[formtarget]'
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

type WatchedField = {
  ref: WeakRef<HTMLInputElement>
  submittedValue: string | null
  edited: boolean
}

type WatchedSubmission = {
  snapshot: WatchedFormSnapshot
  fields: WatchedField[]
  replacement: boolean
  submittedAt: number
  goneAt: number | null
  reportedGone: boolean
  settleTimer: ReturnType<typeof setTimeout> | null
  expiryTimer: ReturnType<typeof setTimeout> | null
}

function snapshotWatchedFields(form: ScannedPasswordForm): WatchedField[] {
  const { parsed } = form
  return [parsed.username, parsed.password, parsed.newPassword, parsed.confirmPassword]
    .filter((field): field is DomPasswordField => field !== null)
    .map((field) => ({
      ref: new WeakRef(field.element),
      // Only match restores against fields whose submitted DOM value was user-tracked.
      submittedValue: field.value === field.element.value ? field.value : null,
      edited: false
    }))
}

function isWatchedEdited(entry: WatchedSubmission | null): boolean {
  return entry !== null && entry.fields.some((field) => field.edited)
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

function isSubmitter(control: unknown): control is HTMLButtonElement | HTMLInputElement {
  return (
    (control instanceof HTMLButtonElement || control instanceof HTMLInputElement) &&
    (control.type === 'submit' || control.type === 'image')
  )
}

function submitterActionOf(
  root: BrowserPasswordFormRoot,
  submitter?: Element | null
): string | null | undefined {
  if (!(root instanceof HTMLFormElement)) {
    return undefined
  }
  const button = isSubmitter(submitter) ? submitter : null
  const target =
    button?.getAttribute('formtarget') ??
    root.getAttribute('target') ??
    document.querySelector('base[target]')?.getAttribute('target')
  if (target && !/^_(self|top|parent)$/i.test(target)) {
    return null
  }
  if (!button?.hasAttribute('formaction')) {
    return undefined
  }
  return webEndpoint(button.formAction)
}

function hasSubmitterOverride(root: BrowserPasswordFormRoot): boolean {
  const tree = root.getRootNode()
  if (root instanceof HTMLFormElement && (tree instanceof Document || tree instanceof ShadowRoot)) {
    for (const control of tree.querySelectorAll(OVERRIDES)) {
      if (isSubmitter(control) && control.form === root) {
        return true
      }
    }
  }
  return false
}

function hasTypedValue(capture: BrowserPasswordGuestCapture): boolean {
  return capture.username !== null || capture.password !== null || capture.newPassword !== null
}

function hasSecretValue(capture: BrowserPasswordGuestCapture): boolean {
  return capture.password !== null || capture.newPassword !== null
}

export function createBrowserPasswordSubmitTracker(
  context: SubmitTrackerContext
): BrowserPasswordSubmitTracker {
  let lastGesture: { capture: BrowserPasswordGuestSubmitted; at: number } | null = null
  let watched: WatchedSubmission | null = null
  let pendingEnter: ReturnType<typeof setTimeout> | undefined
  let resumeExpiredEnter: (() => void) | undefined
  let navigatingFrom: string | undefined

  const clearPendingEnter = (): void => {
    clearTimeout(pendingEnter)
    resumeExpiredEnter = undefined
  }

  const clearWatched = (): void => {
    if (watched) {
      if (watched.settleTimer !== null) {
        clearTimeout(watched.settleTimer)
      }
      if (watched.expiryTimer !== null) {
        clearTimeout(watched.expiryTimer)
      }
      watched.fields.length = 0
      watched = null
    }
  }

  const expireWatched = (): void => {
    const edited = isWatchedEdited(watched)
    clearWatched()
    if (edited) {
      context.onEditedDiscarded('retry')
    }
  }

  const activeWatched = (): WatchedSubmission | null => {
    if (!watched || watched.reportedGone) {
      return null
    }
    if (
      watched.settleTimer === null &&
      performance.now() - watched.submittedAt >= BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS
    ) {
      expireWatched()
      return null
    }
    return watched
  }

  const reportFormReturned = (entry: WatchedSubmission): void => {
    clearWatched()
    lastGesture = null
    const payload: BrowserPasswordGuestFormReturned = {
      formSignature: entry.snapshot.summary.formSignature
    }
    context.port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.formReturned, payload)
  }

  const sendFormGone = (entry: WatchedSubmission): void => {
    if (isWatchedEdited(entry)) {
      clearWatched()
      context.onEditedDiscarded('sticky')
      return
    }
    if (entry.expiryTimer !== null) {
      clearTimeout(entry.expiryTimer)
      entry.expiryTimer = null
    }
    entry.fields.length = 0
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

  const report = (
    form: ScannedPasswordForm,
    source: BrowserPasswordSubmitSource,
    submitter?: Element | null
  ): void => {
    clearPendingEnter()
    context.flushTyped()
    const capture = context.captureOf(form)
    if (!hasTypedValue(capture)) {
      return
    }
    const fields = hasSecretValue(capture) ? snapshotWatchedFields(form) : []
    // Prefer a real submitter to distinguish alternate routes and a blocked repeat Enter.
    const repeat =
      source === 'enter' && lastGesture && samePasswordInput(lastGesture.capture, capture)
        ? lastGesture
        : null
    if (source === 'enter' && (repeat || hasSubmitterOverride(form.root))) {
      const send = (): void => submit(form, { ...capture, source, submitterAction: null }, fields)
      if (repeat && performance.now() - repeat.at >= BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS) {
        resumeExpiredEnter = send
      }
      navigatingFrom = undefined
      pendingEnter = setTimeout(() => {
        resumeExpiredEnter = undefined
        if (navigatingFrom === undefined || navigatingFrom !== window.navigation.currentEntry?.id) {
          send()
        }
      }, 0)
    } else {
      submit(
        form,
        { ...capture, source, submitterAction: submitterActionOf(form.root, submitter) },
        fields
      )
    }
  }

  const submit = (
    form: ScannedPasswordForm,
    capture: BrowserPasswordGuestSubmitted,
    fields: WatchedField[]
  ): void => {
    const now = performance.now()
    if (
      !isWatchedEdited(watched) &&
      lastGesture &&
      samePasswordInput(lastGesture.capture, capture) &&
      (lastGesture.capture.submitterAction === capture.submitterAction ||
        (capture.source === 'enter' && lastGesture.capture.source === 'enter')) &&
      now - lastGesture.at < SAME_GESTURE_MS
    ) {
      return
    }
    if (
      watched?.reportedGone &&
      hasSecretValue(capture) &&
      now - watched.submittedAt < BROWSER_PASSWORD_RETRACTION_MS &&
      (matchesWatchedForm(context.scanner, form, watched.snapshot) ||
        !isWatchedFormOffScreen(watched.snapshot) ||
        hasMatchingVisiblePasswordForm(context.scanner, watched.snapshot))
    ) {
      // A fast retry or return of the previous form before the 500ms DOM check retracts its offer.
      reportFormReturned(watched)
    }
    lastGesture = { capture, at: now }
    context.port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.submitted, capture)
    context.onSubmitted(form, capture)
    if (!hasSecretValue(capture)) {
      return
    }
    const replacement = Boolean(
      watched &&
      !watched.snapshot.root.deref()?.isConnected &&
      form.root instanceof HTMLFormElement &&
      matchesWatchedForm(context.scanner, form, watched.snapshot)
    )
    clearWatched()
    const entry: WatchedSubmission = {
      snapshot: snapshotWatchedForm(form, context.scanner.summaryOf(form)),
      fields,
      replacement,
      submittedAt: now,
      goneAt: null,
      reportedGone: false,
      settleTimer: null,
      expiryTimer: null
    }
    // Release submitted field values once the same-document window expires, even on static pages.
    entry.expiryTimer = setTimeout(() => {
      if (watched === entry && !entry.reportedGone && entry.settleTimer === null) {
        expireWatched()
      }
    }, BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS)
    watched = entry
  }

  // Only the replacement's native submission can distinguish its retry from an older redirect.
  window.navigation?.addEventListener('navigate', (event) => {
    if (!event.isTrusted || event.defaultPrevented || event.destination.sameDocument) {
      return
    }
    // A later listener can intercept the navigation and change this document's history entry.
    navigatingFrom = window.navigation.currentEntry?.id
    context.onNavigate()
    // A script can navigate before the deferred Enter fires, after main's six-second timeout.
    const retry = resumeExpiredEnter
    if (retry) {
      clearPendingEnter()
      retry()
    }
    const entry = watched
    const pending =
      entry !== null &&
      !entry.reportedGone &&
      performance.now() - entry.submittedAt < BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS
    context.reportNavigationInput(
      event,
      pending ? lastGesture?.capture : undefined,
      entry !== null && !entry.reportedGone && isWatchedEdited(entry)
    )
    if (!entry || (!retry && !entry.replacement)) {
      return
    }
    const source = event.sourceElement
    const root = isSubmitter(source) ? source.form : source
    if (retry || (root && root === entry.snapshot.root.deref())) {
      // A later page listener can still cancel this load or intercept it in the current document.
      const retract = (): void => {
        if (watched === entry) {
          reportFormReturned(entry)
        }
      }
      event.signal.addEventListener('abort', retract, { once: true })
      if (retry) {
        return
      }
      window.navigation.addEventListener('currententrychange', retract, {
        once: true,
        signal: event.signal
      })
      context.port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.retryNavigation, {
        formSignature: entry.snapshot.summary.formSignature
      })
    }
  })

  const reportRoot = (
    root: BrowserPasswordFormRoot,
    source: BrowserPasswordSubmitSource,
    submitter?: Element | null
  ): void => {
    const form = context.scanner.scan().find((candidate) => candidate.root === root)
    if (form) {
      report(form, source, submitter)
    }
  }

  return {
    editedSubmission(input, value) {
      const current = activeWatched()
      if (!current) {
        return null
      }
      const field = current.fields.find((candidate) => candidate.ref.deref() === input)
      if (!field || credentialFieldKind(input) !== 'credential') {
        return null
      }
      const wasEdited = isWatchedEdited(current)
      field.edited = field.submittedValue === null || value !== field.submittedValue
      if (isWatchedEdited(current)) {
        return 'edited'
      }
      return wasEdited ? 'restored' : null
    },
    watchStateFor(input) {
      const current = activeWatched()
      return {
        hasActiveWatch: current !== null,
        watchesField:
          current !== null && current.fields.some((candidate) => candidate.ref.deref() === input)
      }
    },
    onSubmit(event) {
      const target = event.composedPath()[0]
      if (event.isTrusted && target instanceof HTMLFormElement) {
        reportRoot(formRootOf(target), 'submit', event.submitter)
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
        reportRoot(formRootOf(control), 'button', control)
      }
    },
    checkFormGone() {
      if (!watched) {
        return
      }
      const elapsed = performance.now() - watched.submittedAt
      if (watched.reportedGone) {
        if (elapsed >= BROWSER_PASSWORD_RETRACTION_MS) {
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
        expireWatched()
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
      clearPendingEnter()
      clearWatched()
    }
  }
}
