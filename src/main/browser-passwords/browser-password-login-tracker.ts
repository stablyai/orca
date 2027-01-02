import type {
  BrowserPasswordFormSummary,
  BrowserPasswordGuestCapture
} from '../../shared/browser/passwords/browser-passwords-types'
import {
  BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS,
  BROWSER_PASSWORD_RETRACTION_MS,
  isSameBrowserPasswordForm,
  samePasswordInput,
  targetsPasswordAction,
  webEndpoint
} from '../../shared/browser/passwords/browser-password-same-form'
import { registrableDomainOf } from './browser-password-origin'
import {
  BrowserPasswordUsernames,
  type UsernameCandidate,
  USERNAME_CANDIDATE_TTL_MS
} from './browser-password-usernames'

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
  // With overlapping logins, only this action can confirm the submission. Null means ambiguous.
  requiredAction?: string | null
  competingForm?: { origin: string; formSignature: string; action: string | null }
  pendingDestination?: string | null
  canConfirmRetry: boolean
  // submitted: still on the same document, and only the form going away counts as success (an
  // in-page route change alone doesn't, as in Chromium); navigating: a cross-document load
  // started; loaded: the next document is ready and we wait to see if the form comes back.
  stage: 'submitted' | 'navigating' | 'loaded'
  cancelTimer: (() => void) | null
}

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

function endpoint(
  capture: Pick<BrowserPasswordGuestCapture, 'action' | 'submitterAction'>
): string | null {
  const { action, submitterAction: url = action } = capture
  return webEndpoint(url)
}

function requiredAction(
  current: BrowserPasswordGuestCapture,
  other: BrowserPasswordGuestCapture | { action: string | null } | undefined,
  previous?: string | null
): string | null | undefined {
  if (
    !other ||
    ('formSignature' in other &&
      samePasswordInput(current, other) &&
      current.submitterAction === other.submitterAction)
  ) {
    return previous
  }
  // Keep one action, never the previous login. More competitors make the redirect ambiguous.
  if (previous !== undefined) {
    return null
  }
  // A different credential edit on the same form invalidates the submission even across formaction.
  if (
    'formSignature' in other &&
    other.formSignature === current.formSignature &&
    !samePasswordInput(current, other)
  ) {
    return null
  }
  const action = endpoint(current)
  const competing = endpoint(other)
  return competing && action !== competing ? action : null
}

function hasSecret(capture: BrowserPasswordGuestCapture): boolean {
  return Boolean(capture.password || capture.newPassword)
}

function isMatchingPendingCapture(
  attempt: Attempt,
  pending: { origin: string; capture: BrowserPasswordGuestCapture } | null
): boolean {
  return (
    pending !== null &&
    pending.origin === attempt.origin &&
    samePasswordInput(attempt.capture, pending.capture)
  )
}

function isRecordedCompetingForm(
  attempt: Attempt,
  pending: { origin: string; capture: BrowserPasswordGuestCapture } | null
): boolean {
  const recorded = attempt.competingForm
  return (
    recorded !== undefined &&
    pending !== null &&
    recorded.origin === pending.origin &&
    recorded.formSignature === pending.capture.formSignature &&
    recorded.action === endpoint(pending.capture)
  )
}

/**
 * Decides, per browser tab, whether a typed login worked, using Chromium's signals rebuilt from
 * DOM and navigation events: provisional save on typing, failure on an HTTP error or the same form
 * showing up again, success when the next page settles without it or the submitted form goes away.
 */
export class BrowserPasswordLoginTracker {
  private pendingCapture: { origin: string; capture: BrowserPasswordGuestCapture } | null = null
  private attempt: Attempt | null = null
  private changedUsername?: { origin: string; previous: UsernameCandidate; started: boolean }
  private lastSameDocSuccess: SameDocSuccess | null = null
  private readonly usernames = new BrowserPasswordUsernames(() => this.options.now())

  constructor(private readonly options: BrowserPasswordLoginTrackerOptions) {}

  typed(origin: string, capture: BrowserPasswordGuestCapture): void {
    if (hasSecret(capture)) {
      this.preservePendingCompetitor(origin, capture)
      this.pendingCapture = { origin, capture }
    } else if (
      this.pendingCapture?.origin === origin &&
      this.pendingCapture.capture.formSignature === capture.formSignature
    ) {
      this.pendingCapture = null
    }
  }

  private preservePendingCompetitor(origin: string, capture: BrowserPasswordGuestCapture): void {
    if (
      this.attempt &&
      this.attempt.stage !== 'loaded' &&
      this.pendingCapture &&
      (this.pendingCapture.origin !== origin ||
        this.pendingCapture.capture.formSignature !== capture.formSignature ||
        webEndpoint(this.pendingCapture.capture.action) !== webEndpoint(capture.action)) &&
      (this.pendingCapture.origin !== this.attempt.origin ||
        this.pendingCapture.capture.formSignature !== this.attempt.capture.formSignature ||
        webEndpoint(this.pendingCapture.capture.action) !==
          webEndpoint(this.attempt.capture.action)) &&
      !isRecordedCompetingForm(this.attempt, this.pendingCapture)
    ) {
      // Preserve a competing form's constraint before another form's edit or submit replaces pendingCapture.
      const competing = this.pendingCapture
      this.attempt.requiredAction = requiredAction(
        this.attempt.capture,
        competing.capture,
        this.attempt.requiredAction
      )
      this.attempt.competingForm =
        this.attempt.requiredAction !== null
          ? {
              origin: competing.origin,
              formSignature: competing.capture.formSignature,
              action: endpoint(competing.capture)
            }
          : undefined
    }
  }

  // A script can navigate before the typing debounce. This evidence can only veto an offer.
  navigationInput(
    origin: string,
    username: string | null,
    action: string | null,
    formSignature: string | null = null
  ): void {
    if (username) {
      const previous = this.usernames.peek(origin)
      if (previous && previous.username !== username) {
        this.changedUsername = { origin, previous, started: false }
      }
    }
    const attempt = this.attempt
    if (attempt && attempt.stage !== 'loaded') {
      const recorded = attempt.competingForm
      if (
        recorded &&
        action !== null &&
        formSignature !== null &&
        recorded.origin === origin &&
        recorded.formSignature === formSignature &&
        recorded.action === webEndpoint(action)
      ) {
        return
      }
      attempt.requiredAction = requiredAction(attempt.capture, { action }, attempt.requiredAction)
      if (attempt.requiredAction === null) {
        attempt.competingForm = undefined
      }
    } else if (!attempt) {
      this.pendingCapture = null
    }
  }

  canPickUsername(origin: string): boolean {
    return this.usernames.canPick(origin)
  }

  pickedUsername(origin: string, username: string | null): void {
    const site = registrableDomainOf(origin)
    if (!site) {
      return
    }
    const attempt = this.attempt
    const previous = this.usernames.peek(origin)
    if (username && previous?.username === username) {
      return
    }
    const prior = attempt?.stage === 'submitted' ? attempt : this.lastSameDocSuccess
    const now = this.options.now()
    if (
      !previous &&
      username &&
      prior?.candidate?.username === username &&
      registrableDomainOf(prior.origin) === site &&
      now - prior.startedAt < BROWSER_PASSWORD_RETRACTION_MS &&
      now - prior.candidate.at <= USERNAME_CANDIDATE_TTL_MS
    ) {
      // Only a reported form return can restore this attempt's identity.
      return this.usernames.picked(origin, true)
    }
    this.usernames.picked(origin)
  }

  submitted(origin: string, capture: BrowserPasswordGuestCapture, loading = false): void {
    if (!hasSecret(capture)) {
      if (capture.username) {
        this.usernames.remember(origin, { username: capture.username, at: this.options.now() })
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
    this.preservePendingCompetitor(origin, capture)
    const sameSubmittedForm =
      previous?.stage === 'submitted' &&
      previous.origin === origin &&
      previous.capture.formSignature === capture.formSignature
    // Allow corrections after inline validation unless another form or a live load can still win.
    const overlaps =
      previous?.stage === 'submitted'
        ? previous.requiredAction !== undefined || !sameSubmittedForm
        : loading && previous?.stage === 'navigating'
    this.startAttempt(
      origin,
      capture,
      'submitted',
      overlaps ? previous : undefined,
      loading,
      sameSubmittedForm
    )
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
    // An interrupted request or a 204 response never commits.
    if (this.changedUsername?.started || !rendererInitiated) {
      this.changedUsername = undefined
    } else if (this.changedUsername) {
      this.changedUsername.started = true
    }
    this.lastSameDocSuccess = null
    // A form POST or script navigation the detector saw no submit signal for still counts.
    if (!this.attempt && this.pendingCapture && rendererInitiated) {
      this.startAttempt(this.pendingCapture.origin, this.pendingCapture.capture, 'navigating')
    }
    const attempt = this.attempt
    if (attempt && (attempt.stage === 'submitted' || rendererInitiated)) {
      const pending =
        attempt.stage === 'loaded' ||
        isMatchingPendingCapture(attempt, this.pendingCapture) ||
        isRecordedCompetingForm(attempt, this.pendingCapture)
          ? undefined
          : this.pendingCapture?.capture
      let action = requiredAction(attempt.capture, pending, attempt.requiredAction)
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
    const changed = this.changedUsername
    this.changedUsername = undefined
    if (changed && this.usernames.peek(changed.origin) === changed.previous) {
      this.usernames.picked(changed.origin)
    }
    // A submission that never started its own navigation belongs to the replaced document.
    if (this.attempt?.stage === 'submitted') {
      return this.dropAttempt()
    }
    if (this.attempt?.stage !== 'navigating') {
      return
    }
    this.attempt.pendingDestination = null
    this.attempt.requiredAction = undefined
    this.attempt.competingForm = undefined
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
      if (this.attempt.capture.username) {
        this.usernames.restore(this.attempt.origin, this.attempt.capture.username)
      }
      this.dropAttempt()
      return
    }
    if (this.lastSameDocSuccess?.formSignature === formSignature) {
      const retracted = this.lastSameDocSuccess
      this.lastSameDocSuccess = null
      if (retracted.candidate) {
        this.usernames.restore(retracted.origin, retracted.candidate.username)
      }
      this.options.onLoginRetracted?.()
    }
  }

  dispose(): void {
    this.dropAttempt()
    this.lastSameDocSuccess = null
    this.pendingCapture = null
    this.usernames.dispose()
  }

  private startAttempt(
    origin: string,
    capture: BrowserPasswordGuestCapture,
    stage: Attempt['stage'],
    previous?: Attempt,
    loading = false,
    sameSubmittedForm = false
  ): void {
    this.cancelTimer()
    this.pendingCapture = null
    this.lastSameDocSuccess = null
    const startedAt = this.options.now()
    const candidate = capture.username
      ? { username: capture.username, at: startedAt }
      : this.usernames.peek(origin)
    // Even an unnamed Save could replace an existing blank-username login.
    if (candidate === null) {
      this.dropAttempt()
      return
    }
    if (capture.username) {
      // Clear any earlier site candidate so a later formReturned remembers this attempt's username.
      this.usernames.clear(origin)
    }
    // A same-form correction supersedes its own failed attempt; keep only external constraints.
    const nextRequiredAction =
      sameSubmittedForm && previous?.requiredAction && previous.competingForm
        ? requiredAction(capture, previous.competingForm)
        : requiredAction(capture, previous?.capture, previous?.requiredAction)
    const competingForm =
      nextRequiredAction !== null && nextRequiredAction !== undefined && previous
        ? sameSubmittedForm
          ? previous.competingForm
          : previous.requiredAction === undefined
            ? {
                origin: previous.origin,
                formSignature: previous.capture.formSignature,
                action: endpoint(previous.capture)
              }
            : undefined
        : undefined
    this.attempt = {
      origin,
      capture,
      candidate,
      startedAt,
      requiredAction: nextRequiredAction,
      competingForm,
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
    if (candidate && this.usernames.peek(attempt.origin) === candidate) {
      this.usernames.clear(attempt.origin)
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
    this.changedUsername = undefined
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
}
