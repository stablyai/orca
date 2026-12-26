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

/**
 * How a submitted login ended: worked, rejected by the site, no answer while the form stayed up
 * (a slow page looks the same as a refusal), or the tab moved on before a verdict.
 */
export type BrowserPasswordLoginOutcome = 'succeeded' | 'failed' | 'unconfirmed' | 'abandoned'

type OutcomeListener = (outcome: BrowserPasswordLoginOutcome) => void
/**
 * One registration. Cancel matches it, not the function, so one function can be registered twice.
 * `after` is the count of logins the tracker had seen typed or submitted when it registered.
 */
type ListenerSlot = { hear: OutcomeListener; after: number }

type Attempt = {
  origin: string
  capture: BrowserPasswordGuestCapture
  /** Step-1 username captured when this attempt started, insulated from later non-secret submits. */
  fallbackUsername: string | null
  startedAt: number
  // submitted: still on the same document, and only the form going away counts as success (an
  // in-page route change alone doesn't, as in Chromium); navigating: a cross-document load
  // started; loaded: the next document is ready and we wait to see if the form comes back.
  stage: 'submitted' | 'navigating' | 'loaded'
  cancelTimer: (() => void) | null
  listener: ListenerSlot | null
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
  private pendingCapture: {
    origin: string
    capture: BrowserPasswordGuestCapture
    seen: number
  } | null = null
  private attempt: Attempt | null = null
  private lastSameDocSuccess: SameDocSuccess | null = null
  private usernameCandidates: UsernameCandidate[] = []
  private nextAttemptListener: ListenerSlot | null = null
  // Logins typed or submitted so far, so a listener can tell the ones from before it registered.
  private seen = 0

  constructor(private readonly options: BrowserPasswordLoginTrackerOptions) {}

  /**
   * Hears, once, how the next attempt to start ends, of a login typed or submitted after this call.
   * Returns a cancel. An agent login sets this just before Orca submits, so the verdict it gets is
   * for its own submit and no earlier one.
   */
  awaitNextAttemptOutcome(listener: OutcomeListener): () => void {
    const slot: ListenerSlot = { hear: listener, after: this.seen }
    this.nextAttemptListener = slot
    return () => {
      if (this.nextAttemptListener === slot) {
        this.nextAttemptListener = null
      }
      if (this.attempt?.listener === slot) {
        this.attempt.listener = null
      }
    }
  }

  typed(origin: string, capture: BrowserPasswordGuestCapture): void {
    if (hasSecret(capture)) {
      this.pendingCapture = { origin, capture, seen: this.see() }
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
    const replaced = this.startAttempt(origin, capture, 'submitted', this.see())
    this.schedule(BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS, () => {
      if (this.attempt?.stage === 'submitted') {
        // Not saved, as Proton does, but not called a refusal either: the site may still answer.
        this.endAttempt('unconfirmed')
      }
    })
    // Told last, once the new attempt has its timer: a listener that throws cannot leave it without
    // one, and one that moves it on (a navigation, a loaded page) keeps the timer that move set.
    replaced?.hear('abandoned')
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
      const { origin, capture, seen } = this.pendingCapture
      this.startAttempt(origin, capture, 'navigating', seen)?.hear('abandoned')
      return
    }
    this.pendingCapture = null
    this.endAttempt('abandoned')
  }

  navigated(httpStatus: number): void {
    if (this.attempt?.stage !== 'navigating') {
      return
    }
    if (httpStatus >= 400) {
      this.endAttempt('failed')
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
      this.endAttempt('failed')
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
      this.endAttempt('failed')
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
    try {
      this.endAttempt('abandoned')
    } finally {
      // Cleared even when the attempt's listener throws. A listener that submits again while it
      // hears `abandoned` starts a new attempt and timer: drop those too, without telling anyone.
      this.cancelTimer()
      this.attempt = null
      this.lastSameDocSuccess = null
      this.nextAttemptListener = null
      this.pendingCapture = null
      this.usernameCandidates = []
    }
  }

  private see(): number {
    this.seen += 1
    return this.seen
  }

  /**
   * Makes a new attempt current. A newer submit replaces the old attempt, which then never gets a
   * verdict of its own: its listener is returned for the caller to tell `abandoned` once the new
   * attempt is set up, so a listener that calls back into the tracker finds the new attempt.
   */
  private startAttempt(
    origin: string,
    capture: BrowserPasswordGuestCapture,
    stage: Attempt['stage'],
    seen: number
  ): ListenerSlot | null {
    const replaced = this.attempt?.listener ?? null
    this.cancelTimer()
    this.pendingCapture = null
    this.lastSameDocSuccess = null
    if (capture.username) {
      // Clear any earlier site candidate so a later formReturned remembers this attempt's username.
      this.clearUsername(origin)
    }
    // A login typed before the listener registered is not its caller's submit (a page script can
    // navigate away with it): that attempt goes on without the listener, which waits for the next.
    const waiting = this.nextAttemptListener
    const listener = waiting && seen > waiting.after ? waiting : null
    if (listener) {
      this.nextAttemptListener = null
    }
    this.attempt = {
      origin,
      capture,
      fallbackUsername: capture.username ? null : this.peekUsername(origin),
      startedAt: this.options.now(),
      stage,
      cancelTimer: null,
      listener
    }
    return replaced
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
    // The save offer first, so a listener that throws cannot drop it; the listener hears even if
    // the offer throws.
    try {
      this.options.onLoginSucceeded({ origin: attempt.origin, capture: attempt.capture, username })
    } finally {
      attempt.listener?.hear('succeeded')
    }
  }

  navigationFailed(): void {
    this.endAttempt('abandoned')
  }

  private endAttempt(outcome: Exclude<BrowserPasswordLoginOutcome, 'succeeded'>): void {
    const listener = this.attempt?.listener
    this.cancelTimer()
    this.pendingCapture = null
    this.attempt = null
    listener?.hear(outcome)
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
