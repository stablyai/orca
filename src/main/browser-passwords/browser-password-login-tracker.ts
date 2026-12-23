import type {
  BrowserPasswordFormSummary,
  BrowserPasswordGuestCapture,
  BrowserPasswordGuestSubmitted
} from '../../shared/browser/passwords/browser-passwords-types'
import {
  BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS,
  isSameBrowserPasswordForm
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
  // submitted: still on the same document, and only the form going away counts as success (an
  // in-page route change alone doesn't, as in Chromium); navigating: a cross-document load
  // started. After commit, wait for the next document to load and check for a returning form.
  stage: 'submitted' | 'navigating' | 'committed' | 'loaded'
  navigationUrl?: string
  retry?: BrowserPasswordGuestCapture
  cancelTimer: (() => void) | null
}

type UsernameCandidate = { site: string; username: string | null; at: number }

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

function actionEndpointOf(action: string): string {
  try {
    const url = new URL(action)
    return `${url.origin}${url.pathname}`
  } catch {
    return action
  }
}

function sameLogin(a: BrowserPasswordGuestCapture, b: BrowserPasswordGuestCapture): boolean {
  return (
    a.formSignature === b.formSignature &&
    a.username === b.username &&
    a.password === b.password &&
    a.newPassword === b.newPassword
  )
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
  private submittedInDocument = false
  private lastSameDocSuccess: SameDocSuccess | null = null
  private usernameCandidates: UsernameCandidate[] = []

  constructor(private readonly options: BrowserPasswordLoginTrackerOptions) {}

  typed(origin: string, capture: BrowserPasswordGuestCapture): void {
    // After a submission, edits can disambiguate that attempt but cannot start a new one.
    if (hasSecret(capture) && (!this.submittedInDocument || this.attempt?.stage === 'submitted')) {
      this.pendingCapture = { origin, capture }
    } else if (
      this.pendingCapture?.origin === origin &&
      this.pendingCapture.capture.formSignature === capture.formSignature
    ) {
      this.pendingCapture = null
    }
  }

  submitted(origin: string, capture: BrowserPasswordGuestSubmitted, loading = true): void {
    if (!hasSecret(capture)) {
      // A native-only step has no submit gesture. Keep the previous account until it commits.
      if (capture.source === 'navigate') {
        this.pendingCapture = { origin, capture }
      } else if (capture.username) {
        this.rememberUsername(origin, capture.username)
      }
      return
    }
    this.submittedInDocument = true
    // The first request can still commit if the page ignores or cancels the second submission.
    // A 204 starts navigation but never commits or emits did-fail-load.
    if (loading && this.attempt?.stage === 'navigating' && this.attempt.origin === origin) {
      // An ignored Enter followed by a link to the same endpoint cannot confirm a new account.
      const retry = capture.source === 'navigate' || sameLogin(this.attempt.capture, capture)
      this.attempt.retry = retry ? capture : undefined
      return
    }
    this.startAttempt(origin, capture, 'submitted')
    this.schedule(BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS, () => {
      if (this.attempt?.stage === 'submitted') {
        this.dropAttempt()
      }
    })
  }

  navigationStarted(rendererInitiated: boolean, url?: string): void {
    // A fresh native username step can supersede an unfinished POST or a 204.
    if (rendererInitiated && this.pendingCapture && !hasSecret(this.pendingCapture.capture)) {
      const { origin, capture } = this.pendingCapture
      return this.startAttempt(origin, capture, 'navigating')
    }
    // Electron can start an unrelated load without emitting did-fail-load for a superseded POST.
    const retry = this.attempt?.retry
    if (this.attempt?.stage === 'navigating' && !retry) {
      return this.dropAttempt()
    }
    const submitted = this.attempt?.stage === 'submitted' ? this.attempt.capture : retry
    const typed = this.pendingCapture?.capture
    if (submitted && (retry || (typed && !sameLogin(submitted, typed)))) {
      // A redirect alone cannot confirm an ignored Enter or a competing login.
      const endpoint = rendererInitiated && url ? actionEndpointOf(url) : null
      const submittedAction = submitted.action ?? submitted.documentAction
      const typedAction = typed?.action ?? typed?.documentAction
      if (
        !endpoint ||
        // A submitter or page handler can override the form action on both requests.
        (url !== this.attempt?.navigationUrl &&
          (!submittedAction || actionEndpointOf(submittedAction) !== endpoint)) ||
        (typed && (!typedAction || actionEndpointOf(typedAction) === endpoint))
      ) {
        return this.dropAttempt()
      }
    }
    if (retry && this.attempt) {
      this.startAttempt(this.attempt.origin, retry, 'navigating')
    }
    if (this.attempt && (this.attempt.stage === 'submitted' || rendererInitiated)) {
      this.pendingCapture = null
      this.attempt.stage = 'navigating'
      this.attempt.navigationUrl = rendererInitiated ? url : undefined
      this.cancelTimer()
      return
    }
    // A form POST or script navigation the detector saw no submit signal for still counts.
    if (this.pendingCapture && rendererInitiated) {
      this.startAttempt(this.pendingCapture.origin, this.pendingCapture.capture, 'navigating')
      return
    }
    this.dropAttempt()
  }

  navigated(httpStatus: number): void {
    this.submittedInDocument = false
    this.lastSameDocSuccess = null
    // A committed request cannot confirm a different submission that never started navigating.
    if (this.attempt?.stage !== 'navigating' || httpStatus >= 400) {
      return this.dropAttempt()
    }
    if (!hasSecret(this.attempt.capture)) {
      this.rememberUsername(this.attempt.origin, this.attempt.capture.username)
      return this.dropAttempt()
    }
    this.attempt.retry = undefined
    this.attempt.stage = 'committed'
  }

  /** The next document is parsed; from here it has a moment to show the same form again. */
  documentReady(): void {
    if (this.attempt?.stage === 'committed') {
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
    if (attempt?.stage === 'submitted' && attempt.capture.formSignature === formSignature) {
      this.succeed()
    }
  }

  formReturned(formSignature: string, reason: 'return' | 'edit' = 'return'): void {
    if (this.attempt?.retry?.formSignature === formSignature) {
      this.attempt.retry = undefined
    }
    if (
      this.attempt?.stage === 'submitted' &&
      this.attempt.capture.formSignature === formSignature
    ) {
      const { origin, capture } = this.attempt
      if (capture.username && this.peekUsername(origin) === undefined) {
        this.rememberUsername(origin, reason === 'return' ? capture.username : null)
      }
      this.dropAttempt()
      return
    }
    if (this.lastSameDocSuccess?.formSignature === formSignature) {
      const retracted = this.lastSameDocSuccess
      this.lastSameDocSuccess = null
      if (retracted.username && this.peekUsername(retracted.origin) === undefined) {
        this.rememberUsername(retracted.origin, reason === 'return' ? retracted.username : null)
      }
      this.options.onLoginRetracted?.()
    }
  }

  dispose(): void {
    this.dropAttempt()
    this.submittedInDocument = false
    this.lastSameDocSuccess = null
    this.usernameCandidates = []
  }

  private startAttempt(
    origin: string,
    capture: BrowserPasswordGuestCapture,
    stage: Attempt['stage']
  ): void {
    this.cancelTimer()
    this.pendingCapture = null
    this.lastSameDocSuccess = null
    const previous = this.peekUsername(origin)
    // An edit invalidates the account. Even an unnamed save could replace another credential.
    if (!capture.username && previous === null) {
      return this.dropAttempt()
    }
    if (capture.username && hasSecret(capture)) {
      // Clear any earlier site candidate so a later formReturned remembers this attempt's username.
      this.clearUsername(origin)
    }
    this.attempt = {
      origin,
      capture,
      fallbackUsername: capture.username ? null : (previous ?? null),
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

  private rememberUsername(origin: string, username: string | null): void {
    const site = registrableDomainOf(origin)
    if (!site) {
      return
    }
    this.usernameCandidates = [
      { site, username, at: this.options.now() },
      ...this.usernameCandidates.filter((candidate) => candidate.site !== site)
    ].slice(0, MAX_USERNAME_CANDIDATES)
  }

  private peekUsername(origin: string): string | null | undefined {
    const site = registrableDomainOf(origin)
    const cutoff = this.options.now() - USERNAME_CANDIDATE_TTL_MS
    const candidate = this.usernameCandidates.find(
      (entry) => entry.site === site && entry.at >= cutoff
    )
    return candidate?.username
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
