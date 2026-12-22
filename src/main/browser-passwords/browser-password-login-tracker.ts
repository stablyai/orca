import type {
  BrowserPasswordFormSummary,
  BrowserPasswordGuestCapture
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
  // started; loaded: the next document is ready and we wait to see if the form comes back.
  stage: 'submitted' | 'awaitingAction' | 'navigating' | 'loaded'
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
    if (
      this.attempt?.stage === 'awaitingAction' &&
      (hasSecret(capture) || this.attempt.capture.formSignature === capture.formSignature)
    ) {
      this.dropAttempt()
    }
    if (hasSecret(capture)) {
      this.pendingCapture = { origin, capture }
    } else if (
      this.pendingCapture?.origin === origin &&
      this.pendingCapture.capture.formSignature === capture.formSignature
    ) {
      this.pendingCapture = null
    }
  }

  submitted(origin: string, capture: BrowserPasswordGuestCapture): void {
    if (!hasSecret(capture)) {
      if (capture.username) {
        this.rememberUsername(origin, capture.username)
      }
      return
    }
    this.startAttempt(origin, capture, 'submitted')
    this.schedule(BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS, () => {
      if (this.attempt?.stage === 'submitted' || this.attempt?.stage === 'awaitingAction') {
        this.dropAttempt()
      }
    })
  }

  navigationStarted(rendererInitiated: boolean, url?: string, documentUrl?: string): void {
    this.lastSameDocSuccess = null
    const attempt = this.attempt
    const newer = this.pendingCapture
    if (
      attempt?.stage === 'awaitingAction' &&
      (!rendererInitiated || attempt.capture.action !== url)
    ) {
      return this.dropAttempt()
    }
    if (
      newer &&
      attempt?.stage === 'submitted' &&
      (newer.capture.formSignature !== attempt.capture.formSignature ||
        newer.capture.username !== attempt.capture.username)
    ) {
      // A missing form action can POST to the current document.
      const earlierMatch = attempt.capture.action === url
      const newerMatch = newer.capture.action === url
      const implicit = url === documentUrl && (!attempt.capture.action || !newer.capture.action)
      if (!rendererInitiated || !url || implicit || earlierMatch === newerMatch) {
        return this.dropAttempt()
      }
      if (newerMatch) {
        // A password-only follow-up can be a PIN for the earlier account.
        if (!newer.capture.username) {
          return this.dropAttempt()
        }
        return this.startAttempt(newer.origin, newer.capture, 'navigating')
      }
    }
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
      attempt.stage !== 'awaitingAction' &&
      attempt.capture.formSignature === formSignature
    ) {
      this.succeed()
    }
  }

  formReturned(formSignature: string, documentUrl?: string): void {
    if (
      this.attempt?.stage === 'submitted' &&
      this.attempt.capture.formSignature === formSignature
    ) {
      if (this.attempt.capture.username && !this.peekUsername(this.attempt.origin)) {
        this.rememberUsername(this.attempt.origin, this.attempt.capture.username)
      }
      const newer = this.pendingCapture
      if (
        newer?.capture.username &&
        newer.capture.action &&
        (this.attempt.capture.action ?? documentUrl) !== newer.capture.action &&
        !isSameBrowserPasswordForm(newer.capture, this.attempt.capture)
      ) {
        // Retain only the distinct form's candidate until the original timer expires.
        this.attempt = {
          ...this.attempt,
          ...newer,
          fallbackUsername: null,
          startedAt: this.options.now(),
          stage: 'awaitingAction'
        }
        this.pendingCapture = null
      } else {
        this.dropAttempt()
      }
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
    stage: Attempt['stage']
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
