import type {
  BrowserPasswordFormSummary,
  BrowserPasswordGuestCapture
} from '../../shared/browser/passwords/browser-passwords-types'
import {
  BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS,
  BROWSER_PASSWORD_RETRACTION_MS,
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
  candidate?: UsernameCandidate
  startedAt: number
  // submitted: still on the same document, and only the form going away counts as success (an
  // in-page route change alone doesn't, as in Chromium); navigating: a cross-document load
  // started; loaded: the next document is ready and we wait to see if the form comes back.
  stage: 'submitted' | 'navigating' | 'loaded'
  cancelTimer: (() => void) | null
}

type UsernameCandidate = { username: string; at: number }

type SameDocSuccess = Pick<Attempt, 'origin' | 'startedAt' | 'candidate'> & {
  formSignature: string
}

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
  private readonly usernameCandidates = new Map<string, UsernameCandidate>()
  private readonly unresolvedPicks = new Map<string, number>()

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

  pickedUsername(origin: string, username: string | null): void {
    const site = registrableDomainOf(origin)
    if (!site) {
      return
    }
    const previous = this.peekUsername(origin)
    if (username && previous?.username === username) {
      return
    }
    const attempt = this.attempt?.stage === 'submitted' ? this.attempt : null
    const prior = attempt ?? this.lastSameDocSuccess
    const now = this.options.now()
    if (
      previous === undefined &&
      username &&
      prior?.candidate?.username === username &&
      registrableDomainOf(prior.origin) === site &&
      now - prior.startedAt < BROWSER_PASSWORD_RETRACTION_MS &&
      now - prior.candidate.at <= USERNAME_CANDIDATE_TTL_MS
    ) {
      // Only a reported form return can restore this attempt's identity.
      return
    }
    if (attempt && !attempt.capture.username && registrableDomainOf(attempt.origin) === site) {
      this.cancelTimer()
      this.attempt = null
    }
    this.rememberUsername(origin, null)
  }

  submitted(origin: string, capture: BrowserPasswordGuestCapture): void {
    if (!hasSecret(capture)) {
      if (capture.username) {
        this.rememberUsername(origin, { username: capture.username, at: this.options.now() })
      }
      return
    }
    this.startAttempt(origin, capture, 'submitted')
    this.schedule(BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS, () => {
      if (this.attempt?.stage === 'submitted') {
        this.dropAttempt()
      }
    })
  }

  navigationStarted(rendererInitiated: boolean): void {
    this.lastSameDocSuccess = null
    if (this.attempt && (this.attempt.stage === 'submitted' || rendererInitiated)) {
      this.attempt.stage = 'navigating'
      this.cancelTimer()
      return
    }
    // A form POST or script navigation the detector saw no submit signal for still counts.
    if (this.pendingCapture && rendererInitiated) {
      this.startAttempt(this.pendingCapture.origin, this.pendingCapture.capture, 'navigating')
      return
    }
    this.pendingCapture = null
    this.dropAttempt()
  }

  navigated(httpStatus: number): void {
    if (this.attempt?.stage !== 'navigating') {
      return
    }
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
      if (this.attempt.candidate && this.peekUsername(this.attempt.origin) === undefined) {
        this.rememberUsername(this.attempt.origin, this.attempt.candidate)
      }
      this.dropAttempt()
      return
    }
    if (this.lastSameDocSuccess?.formSignature === formSignature) {
      const retracted = this.lastSameDocSuccess
      this.lastSameDocSuccess = null
      if (retracted.candidate && this.peekUsername(retracted.origin) === undefined) {
        this.rememberUsername(retracted.origin, retracted.candidate)
      }
      this.options.onLoginRetracted?.()
    }
  }

  dispose(): void {
    this.dropAttempt()
    this.lastSameDocSuccess = null
    this.pendingCapture = null
    this.usernameCandidates.clear()
    this.unresolvedPicks.clear()
  }

  private startAttempt(
    origin: string,
    capture: BrowserPasswordGuestCapture,
    stage: Attempt['stage']
  ): void {
    this.cancelTimer()
    this.pendingCapture = null
    this.lastSameDocSuccess = null
    const startedAt = this.options.now()
    const candidate = capture.username
      ? { username: capture.username, at: startedAt }
      : this.peekUsername(origin)
    // Even an unnamed Save could replace an existing blank-username login.
    if (candidate === null) {
      this.dropAttempt()
      return
    }
    if (capture.username) {
      // Clear any earlier site candidate so a later formReturned remembers this attempt's username.
      this.clearUsername(origin)
    }
    this.attempt = {
      origin,
      capture,
      candidate,
      startedAt,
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
    const { candidate, startedAt } = attempt
    const username = candidate?.username ?? null
    if (candidate && this.peekUsername(attempt.origin) === candidate) {
      this.clearUsername(attempt.origin)
    }
    this.lastSameDocSuccess = isSameDoc
      ? {
          origin: attempt.origin,
          formSignature: attempt.capture.formSignature,
          candidate,
          startedAt
        }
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

  private rememberUsername(origin: string, candidate: UsernameCandidate | null): void {
    const site = registrableDomainOf(origin)
    if (!site) {
      return
    }
    this.clearUsername(origin)
    if (candidate) {
      this.usernameCandidates.set(site, candidate)
    } else {
      // An unrelated sign-in cannot evict an unresolved pick from the candidate list.
      this.unresolvedPicks.set(site, this.options.now())
    }
    const entries = candidate ? this.usernameCandidates : this.unresolvedPicks
    const oldest = entries.keys().next().value
    if (entries.size > MAX_USERNAME_CANDIDATES && oldest) {
      entries.delete(oldest)
    }
  }

  private peekUsername(origin: string): UsernameCandidate | null | undefined {
    const site = registrableDomainOf(origin)
    if (!site) {
      return undefined
    }
    const cutoff = this.options.now() - USERNAME_CANDIDATE_TTL_MS
    const pickedAt = this.unresolvedPicks.get(site)
    if (pickedAt !== undefined && pickedAt >= cutoff) {
      return null
    }
    const candidate = this.usernameCandidates.get(site)
    return candidate && candidate.at >= cutoff ? candidate : undefined
  }

  private clearUsername(origin: string): void {
    const site = registrableDomainOf(origin)
    if (site) {
      this.usernameCandidates.delete(site)
      this.unresolvedPicks.delete(site)
    }
  }
}
