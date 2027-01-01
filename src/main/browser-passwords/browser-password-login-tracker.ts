import type {
  BrowserPasswordFormSummary,
  BrowserPasswordGuestCapture
} from '../../shared/browser/passwords/browser-passwords-types'
import {
  BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS,
  isSameBrowserPasswordForm,
  samePasswordInput,
  targetsPasswordAction,
  webEndpoint
} from '../../shared/browser/passwords/browser-password-same-form'
import { registrableDomainOf } from './browser-password-origin'

/** A login the tracker decided succeeded: offer to save it. */
export type BrowserPasswordSucceededLogin = {
  origin: string
  capture: BrowserPasswordGuestCapture
  /** The form's own username, else one typed on an earlier step of the same site. */
  username: string | null
}

type Attempt = {
  origin: string
  capture: BrowserPasswordGuestCapture
  /** Step-1 username captured when this attempt started, insulated from later non-secret submits. */
  fallbackUsername: string | null
  startedAt: number
  // With overlapping logins, only this action can confirm the submission. Null means ambiguous.
  requiredAction?: string | null
  pendingDestination?: string | null
  canConfirmRetry: boolean
  // submitted: still on the same document, and only the form going away counts as success (an
  // in-page route change alone doesn't, as in Chromium); navigating: a cross-document load
  // started; loaded: the next document is ready and we wait to see if the form comes back.
  stage: 'submitted' | 'navigating' | 'loaded'
  cancelTimer: (() => void) | null
}

type UsernameCandidate = { site: string; username: string; at: number }

type SameDocSuccess = { origin: string; formSignature: string; username: string | null }

export type BrowserPasswordLoginTrackerOptions = {
  onLoginSucceeded: (login: BrowserPasswordSucceededLogin) => void
  /** Called when a same-document login that provisionally succeeded shows its form again. */
  onLoginRetracted?: () => void
  schedule: (delayMs: number, run: () => void) => () => void
  now: () => number
}

// Time the next document gets to show the same form again (Chrome's "form reappeared" failure).
const NEXT_DOCUMENT_SETTLE_MS = 2500
// Chrome keeps a username typed on step one of a sign-in for five minutes.
const USERNAME_CANDIDATE_TTL_MS = 5 * 60 * 1000
const MAX_USERNAME_CANDIDATES = 10

function endpoint(capture: BrowserPasswordGuestCapture): string | null {
  const { action, submitterAction: url = action } = capture
  return webEndpoint(url)
}

function requiredAction(
  current: BrowserPasswordGuestCapture,
  other: BrowserPasswordGuestCapture | undefined,
  previous?: string | null
): string | null | undefined {
  if (
    !other ||
    (samePasswordInput(current, other) && current.submitterAction === other.submitterAction)
  ) {
    return previous
  }
  // Keep one action, never the previous login. More competitors make the redirect ambiguous.
  if (previous !== undefined) {
    return null
  }
  const action = endpoint(current)
  const competing = endpoint(other)
  return competing && action !== competing ? action : null
}

function hasSecret(capture: BrowserPasswordGuestCapture): boolean {
  return Boolean(capture.password || capture.newPassword)
}

/**
 * Decides, per browser tab, whether a typed login worked, using Chromium's signals rebuilt from
 * DOM and navigation events: provisional save on typing, failure on an HTTP error or the same form
 * showing up again, success when the next page settles without it or the submitted form goes away.
 */
export class BrowserPasswordLoginTracker {
  private pendingCapture: { origin: string; capture: BrowserPasswordGuestCapture } | null = null
  private attempt: Attempt | null = null
  private lastSameDocSuccess: SameDocSuccess | null = null
  private usernameCandidates: UsernameCandidate[] = []

  constructor(private readonly options: BrowserPasswordLoginTrackerOptions) {}

  typed(origin: string, capture: BrowserPasswordGuestCapture): void {
    if (hasSecret(capture)) {
      this.pendingCapture = { origin, capture }
    } else if (
      this.pendingCapture?.origin === origin &&
      this.pendingCapture.capture.formSignature === capture.formSignature
    ) {
      this.pendingCapture = null
    }
  }

  submitted(origin: string, capture: BrowserPasswordGuestCapture, loading = false): void {
    if (!hasSecret(capture)) {
      if (capture.username) {
        this.rememberUsername(origin, capture.username)
      }
      return
    }
    const previous = this.attempt ?? undefined
    // A repeat may be blocked while the original request is still in flight.
    if (
      loading &&
      previous?.stage === 'navigating' &&
      (capture.submitterAction === null ||
        capture.submitterAction === previous.capture.submitterAction) &&
      samePasswordInput(capture, previous.capture)
    ) {
      if (this.pendingCapture && samePasswordInput(capture, this.pendingCapture.capture)) {
        this.pendingCapture = null
      }
      if (previous.requiredAction === undefined) {
        // A script can restart its pending load at a different URL from the form action.
        previous.requiredAction = previous.pendingDestination ?? endpoint(previous.capture)
      }
      return
    }
    // Allow corrections after inline validation unless another form or a live load can still win.
    const overlaps =
      previous?.stage === 'submitted'
        ? previous.requiredAction !== undefined ||
          previous.capture.formSignature !== capture.formSignature
        : loading && previous?.stage === 'navigating'
    this.startAttempt(origin, capture, 'submitted', overlaps ? previous : undefined, loading)
    this.schedule(BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS, () => {
      if (this.attempt?.stage === 'submitted') {
        this.dropAttempt()
      }
    })
  }

  retryNavigation(formSignature: string): void {
    const attempt = this.attempt
    if (
      attempt?.stage === 'submitted' &&
      attempt.canConfirmRetry &&
      attempt.capture.formSignature === formSignature
    ) {
      attempt.requiredAction = endpoint(attempt.capture)
    }
  }

  navigationStarted(rendererInitiated: boolean, url?: string): void {
    this.lastSameDocSuccess = null
    // A form POST or script navigation the detector saw no submit signal for still counts.
    if (!this.attempt && this.pendingCapture && rendererInitiated) {
      this.startAttempt(this.pendingCapture.origin, this.pendingCapture.capture, 'navigating')
    }
    const attempt = this.attempt
    if (attempt && (attempt.stage === 'submitted' || rendererInitiated)) {
      let action = requiredAction(
        attempt.capture,
        attempt.stage === 'loaded' ? undefined : this.pendingCapture?.capture,
        attempt.requiredAction
      )
      // An identical retry can also fall through to the original form's native action.
      if (action && action === attempt.pendingDestination && !targetsPasswordAction(url, action)) {
        action = endpoint(attempt.capture)
      }
      if (action !== undefined && (!rendererInitiated || !targetsPasswordAction(url, action))) {
        return this.dropAttempt()
      }
      this.pendingCapture = null
      // A replacement's native retry can only confirm its first navigation.
      attempt.requiredAction = attempt.canConfirmRetry ? null : action
      attempt.pendingDestination =
        rendererInitiated && action === undefined ? webEndpoint(url) : null
      attempt.stage = 'navigating'
      this.cancelTimer()
      return
    }
    this.dropAttempt()
  }

  navigated(httpStatus: number): void {
    // A submission that never started its own navigation belongs to the replaced document.
    if (this.attempt?.stage === 'submitted') {
      return this.dropAttempt()
    }
    if (this.attempt?.stage !== 'navigating') {
      return
    }
    this.attempt.pendingDestination = null
    this.attempt.requiredAction = undefined
    this.pendingCapture = null
    if (httpStatus >= 400) {
      this.dropAttempt()
    }
  }

  /** The next document is parsed; from here it has a moment to show the same form again. */
  documentReady(): void {
    if (this.attempt?.stage === 'navigating') {
      this.awaitSettle()
    }
  }

  /** Page forms matter only while a login that navigated here waits to settle. */
  wantsPageForms(): boolean {
    return this.attempt?.stage === 'loaded'
  }

  pageForms(forms: BrowserPasswordFormSummary[]): void {
    const attempt = this.attempt
    if (
      attempt?.stage === 'loaded' &&
      forms.some((form) => isSameBrowserPasswordForm(form, attempt.capture))
    ) {
      this.dropAttempt()
    }
  }

  formGone(formSignature: string): void {
    const attempt = this.attempt
    if (
      attempt &&
      attempt.stage !== 'navigating' &&
      attempt.capture.formSignature === formSignature
    ) {
      this.succeed()
    }
  }

  formReturned(formSignature: string): void {
    if (
      this.attempt?.stage === 'submitted' &&
      this.attempt.capture.formSignature === formSignature
    ) {
      if (this.attempt.capture.username && !this.peekUsername(this.attempt.origin)) {
        this.rememberUsername(this.attempt.origin, this.attempt.capture.username)
      }
      this.dropAttempt()
      return
    }
    if (this.lastSameDocSuccess?.formSignature === formSignature) {
      const retracted = this.lastSameDocSuccess
      this.lastSameDocSuccess = null
      if (retracted.username && !this.peekUsername(retracted.origin)) {
        this.rememberUsername(retracted.origin, retracted.username)
      }
      this.options.onLoginRetracted?.()
    }
  }

  dispose(): void {
    this.dropAttempt()
    this.lastSameDocSuccess = null
    this.pendingCapture = null
    this.usernameCandidates = []
  }

  private startAttempt(
    origin: string,
    capture: BrowserPasswordGuestCapture,
    stage: Attempt['stage'],
    previous?: Attempt,
    loading = false
  ): void {
    this.cancelTimer()
    this.pendingCapture = null
    this.lastSameDocSuccess = null
    if (capture.username) {
      // Clear any earlier site candidate so a later formReturned remembers this attempt's username.
      this.clearUsername(origin)
    }
    this.attempt = {
      origin,
      capture,
      requiredAction: requiredAction(capture, previous?.capture, previous?.requiredAction),
      canConfirmRetry:
        !loading &&
        previous?.stage === 'submitted' &&
        previous.requiredAction === undefined &&
        previous.origin === origin &&
        // Two password-only captures can belong to different prefilled accounts.
        Boolean(capture.username) &&
        capture.username === previous.capture.username &&
        capture.action === previous.capture.action &&
        capture.submitterAction === previous.capture.submitterAction,
      fallbackUsername: capture.username ? null : this.peekUsername(origin),
      startedAt: this.options.now(),
      stage,
      cancelTimer: null
    }
  }

  private awaitSettle(): void {
    if (!this.attempt) {
      return
    }
    this.attempt.stage = 'loaded'
    this.schedule(NEXT_DOCUMENT_SETTLE_MS, () => {
      if (this.attempt?.stage === 'loaded') {
        this.succeed()
      }
    })
  }

  private succeed(): void {
    const attempt = this.attempt
    if (!attempt) {
      return
    }
    const isSameDoc = attempt.stage === 'submitted'
    this.cancelTimer()
    this.attempt = null
    this.pendingCapture = null
    const username = attempt.capture.username || attempt.fallbackUsername
    // Clear candidates from at or before this attempt without wiping a newer two-step username.
    this.clearUsername(attempt.origin, attempt.startedAt)
    this.lastSameDocSuccess = isSameDoc
      ? { origin: attempt.origin, formSignature: attempt.capture.formSignature, username }
      : null
    this.options.onLoginSucceeded({ origin: attempt.origin, capture: attempt.capture, username })
  }

  navigationFailed(): void {
    this.dropAttempt()
  }

  private dropAttempt(): void {
    this.cancelTimer()
    this.pendingCapture = null
    this.attempt = null
  }

  private schedule(delayMs: number, run: () => void): void {
    if (!this.attempt) {
      return
    }
    this.cancelTimer()
    this.attempt.cancelTimer = this.options.schedule(delayMs, run)
  }

  private cancelTimer(): void {
    this.attempt?.cancelTimer?.()
    if (this.attempt) {
      this.attempt.cancelTimer = null
    }
  }

  private rememberUsername(origin: string, username: string): void {
    const site = registrableDomainOf(origin)
    if (!site) {
      return
    }
    this.usernameCandidates = [
      { site, username, at: this.options.now() },
      ...this.usernameCandidates.filter((candidate) => candidate.site !== site)
    ].slice(0, MAX_USERNAME_CANDIDATES)
  }

  private peekUsername(origin: string): string | null {
    const site = registrableDomainOf(origin)
    const cutoff = this.options.now() - USERNAME_CANDIDATE_TTL_MS
    const candidate = this.usernameCandidates.find(
      (entry) => entry.site === site && entry.at >= cutoff
    )
    return candidate?.username ?? null
  }

  private clearUsername(origin: string, maxAt = Number.POSITIVE_INFINITY): void {
    const site = registrableDomainOf(origin)
    if (!site) {
      return
    }
    this.usernameCandidates = this.usernameCandidates.filter(
      (entry) => entry.site !== site || entry.at > maxAt
    )
  }
}
