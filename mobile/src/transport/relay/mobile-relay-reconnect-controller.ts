import type { MobileRelayRpcSession } from './mobile-relay-rpc-session-contract'
import { PairedE2EEAuthenticationError } from '../../../../src/shared/remote-runtime/relay/client/paired-e2ee-v2-physical-channel'
import { RELAY_STABLE_CONNECTION_MS, RelayRetryDelays } from './mobile-relay-retry-delays'
import { relayDirectorRetryAfterMs } from '../../../../src/shared/remote-runtime/relay/client/relay-director-resolve'
import {
  evaluateRelayRecoveryDeferral,
  isExplicitCredentialRejection,
  isRelayHostOffline,
  isTransportDropEligibleForImmediateRedial,
  nextRecoveryGateForFailure,
  RelayCredentialEligibility,
  shouldStayInRecoveryGate
} from './relay-credential-eligibility'
import type { RelayHostReachability } from './relay-host-reachability'
import { RelayRecoveryEvidence, type RelayRecoveryReporter } from './relay-recovery-evidence'
import { RelayRecoveryFailureCount } from './relay-recovery-failure-count'
import { RelayRetryTimer, type RetryTimerDependencies } from './mobile-relay-retry-timer'
import { RelayGateReprobe } from './mobile-relay-gate-reprobe'
import type { StableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import type { ConnectionState, ForegroundNudgeReason } from '../connection/connection-state'

type RelayCredentialLease = { expiresAt: number; version: number }

export type RelayReconnectDependencies = RetryTimerDependencies & {
  randomBytes: (length: number) => Uint8Array
}

type RecoveryGate = 'external-signal' | 'fresh-credential'
// evidence: an earlier refusal in the attempt, when the final error names no verdict, keeps that verdict standing.
// spare: a speculative dial beside a still-live session (foreground hedge, lease rotation).
// directorRefusal: a director 401 earlier in the attempt, which paces retries without reaching the screen.
type DialOutcome = { evidence?: Error | null; spare?: boolean; directorRefusal?: Error }
type RetainableRelaySession = Pick<MobileRelayRpcSession, 'getFailure' | 'notifyForeground'>

export class RelayReconnectController {
  /** Recovery dials mark the network they go out on (`handoffs.beginDial`, STA-20052). */
  readonly failureCount = new RelayRecoveryFailureCount(RELAY_STABLE_CONNECTION_MS)
  private activeRelayConnectedAt: number | null = null
  private lastForegroundReturnAt: number | null = null
  private nextAttemptAt = 0
  // A director Retry-After deadline; a new holder's redial never runs ahead of it.
  private retryAfterUntil = 0
  private activeSession: RetainableRelaySession | null = null
  private recoveryGate: RecoveryGate | null = null
  private readonly reprobe: RelayGateReprobe
  private readonly retryTimer: RelayRetryTimer
  private readonly credentials = new RelayCredentialEligibility(() => this.dependencies.now())
  private readonly delays = new RelayRetryDelays((length) => this.dependencies.randomBytes(length))
  private readonly evidence = new RelayRecoveryEvidence(this.delays, () => this.dependencies.now())

  constructor(
    private readonly dependencies: RelayReconnectDependencies,
    private readonly onRetry: (resumeCooldown?: () => void) => void,
    onRetryPaused: () => void = () => {},
    private readonly rotationPending: () => boolean = () => false
  ) {
    this.retryTimer = new RelayRetryTimer(dependencies, onRetryPaused)
    this.reprobe = new RelayGateReprobe(
      this.retryTimer,
      this.delays,
      () => this.recoveryGate !== null,
      () => this.onRetry(),
      () => this.nextAttemptAt
    )
    this.failureCount.handoffs.useClock(dependencies)
  }

  setHeld = (held: boolean): void => this.retryTimer.setHeld(held, this.recoveryGate !== null)
  assertHostReachability = (reachability: RelayHostReachability): void =>
    this.evidence.assert(reachability)
  needsRecovery = (state: ConnectionState): boolean =>
    state !== 'connected' && state !== 'connecting' && state !== 'handshaking'
  blocksUntilFreshCredential = (): boolean => this.recoveryGate === 'fresh-credential'
  hasDialableCredential = (...credentials: (RelayCredentialLease | null | undefined)[]): boolean =>
    this.credentials.hasDialable(...credentials)
  recordRejectedCredential = (version: number): void => this.credentials.recordRejected(version)
  retryDelayMs = (minimumMs: number): number | null =>
    this.recoveryGate ? null : Math.max(minimumMs, this.nextAttemptAt - this.dependencies.now())

  reportRecoveryTo(logical: RelayRecoveryReporter): void {
    this.failureCount.reportTo(logical.setRecoveryAttempt)
    this.evidence.reportTo(logical)
  }

  handleForeground(
    logical: StableLogicalRpcClient,
    wasForeground: boolean,
    isBackgroundReturn = !wasForeground
  ): void {
    this.retryTimer.forgetPause()
    if (isBackgroundReturn || !wasForeground) {
      if (isBackgroundReturn) {
        this.lastForegroundReturnAt = this.dependencies.now()
      }
      this.activeSession?.notifyForeground(isBackgroundReturn ? 'app-resume' : 'focus')
      this.reprobe.resetCadence()
      this.reset(true)
    } else if (this.recoveryGate === 'external-signal') {
      this.liftGate()
    }
    this.onRetry()
  }

  handleActiveNudge(logical: StableLogicalRpcClient, reason: ForegroundNudgeReason): void {
    this.retryTimer.forgetPause()
    if (this.recoveryGate === 'external-signal') {
      this.liftGate()
    }
    if (reason === 'app-resume' && this.needsRecovery(logical.getState())) {
      this.reset(true)
    }
    const isLive = (): boolean =>
      logical.getActivePath() === 'relay' && logical.getState() === 'connected'
    // A connectivity handoff (STA-20052) gets one dial ahead of the backoff, never ahead of Retry-After.
    // Beside a live relay the wait is a refused spare's (4429, say), which a handoff does not cut short.
    this.failureCount.handoffs.onNudge(reason, () => {
      this.nextAttemptAt = isLive() ? this.nextAttemptAt : this.retryAfterUntil
      this.onRetry()
    })
    if (this.recoveryGate === 'fresh-credential' || !isLive()) {
      this.onRetry()
    }
  }

  handleStateFailure(logical: StableLogicalRpcClient, state: ConnectionState): Error | null {
    if (!this.needsRecovery(state)) {
      return null
    }
    const failure =
      logical.getActivePath() === 'relay' ? (this.activeSession?.getFailure() ?? null) : null
    if (logical.getActivePath() === 'relay') {
      this.activeSession = null
      const immediate =
        failure !== null &&
        isTransportDropEligibleForImmediateRedial({
          failure,
          isAuthError: failure instanceof PairedE2EEAuthenticationError,
          retryAfterMs: relayDirectorRetryAfterMs(failure),
          lastForegroundReturnAt: this.lastForegroundReturnAt,
          now: this.dependencies.now(),
          failureCount: this.failureCount.current(),
          hasRecoveryGate: this.recoveryGate !== null
        })
      if (failure && !immediate) {
        this.registerFailure(failure)
      } else {
        this.lastForegroundReturnAt = this.activeRelayConnectedAt = null
        this.nextAttemptAt = failure ? this.retryAfterUntil : this.nextAttemptAt
      }
    }
    this.onRetry()
    return failure
  }

  suspendActiveRelay(logical: StableLogicalRpcClient): void {
    if (logical.getActivePath() !== 'relay') {
      return
    }
    this.activeSession = this.activeRelayConnectedAt = null
    logical.suspendActiveSession()
  }

  setActiveSession(session: RetainableRelaySession): void {
    this.evidence.clear()
    this.activeSession = session
    this.activeRelayConnectedAt = this.dependencies.now()
    this.lastForegroundReturnAt = null
    this.nextAttemptAt = 0
    this.retryTimer.forgetPause()
    this.liftGate()
  }

  resetForDirectConnection(): boolean {
    const needsRefresh = this.recoveryGate === 'fresh-credential' || this.credentials.hasRejected()
    this.activeSession = this.activeRelayConnectedAt = null
    this.evidence.clear()
    this.retryTimer.forgetPause()
    if (needsRefresh) {
      this.failureCount.reset()
      // A director Retry-After still stands: the reprobes that follow never dial ahead of it.
      this.nextAttemptAt = this.retryAfterUntil
      this.recoveryGate = 'fresh-credential'
      this.reprobe.reset()
      this.retryTimer.clear()
      return true
    }
    this.reset()
    return false
  }

  // A refreshed or promoted credential supersedes every refused version.
  completeCredentialRefresh(): void {
    this.credentials.clearRejected()
    if (this.recoveryGate === 'fresh-credential') {
      this.evidence.clear()
      this.reset()
    }
  }

  eligibleCredentials<T extends RelayCredentialLease>(
    ...credentials: Array<T | null | undefined>
  ): T[] {
    const eligible = this.credentials.eligible(...credentials)
    if (eligible.length === 0 && this.credentials.hasRejected()) {
      this.holdGate(true, 'fresh-credential')
    }
    return eligible
  }

  armCredentialReprobe(): void {
    if (this.credentials.hasRejected() || this.recoveryGate) {
      this.holdGate(true, this.credentials.hasRejected() ? 'fresh-credential' : this.recoveryGate)
      return
    }
    const delay = this.reprobe.delayMs()
    this.nextAttemptAt = this.dependencies.now() + delay
    this.retryTimer.clear()
    this.reprobe.scheduleTick(delay, false)
  }

  // A durable bundle whose current version is not rejected reopens the gate.
  acceptFreshCredential(version: number): void {
    if (this.recoveryGate === 'fresh-credential' && !this.credentials.isRejected(version)) {
      this.liftGate()
    }
  }

  // Null lets recovery dial now; otherwise the pending timer retries at remainingMs (diagnostics).
  deferral(): { reason: RecoveryGate | 'cooldown' | 'unheld'; remainingMs: number } | null {
    return evaluateRelayRecoveryDeferral({
      recoveryGate: this.recoveryGate,
      takeGatePass: () => this.reprobe.takePass(),
      scheduleGate: () => this.reprobe.schedule(),
      remainingGateMs: () => this.retryTimer.remainingTickMs(),
      isPaused: () => this.retryTimer.isPaused(),
      now: this.dependencies.now(),
      nextAttemptAt: this.nextAttemptAt,
      scheduleCooldown: () => this.scheduleRetry()
    })
  }

  registerFailure(error: Error | null, scheduleRetry = true, dial: DialOutcome = {}): void {
    // Bank rejection evidence before gated early return, except when a live authenticated relay disproves revocation.
    if (!this.activeSession) {
      this.evidence.record(dial.evidence ?? error, dial.directorRefusal ?? error)
    }
    const now = this.dependencies.now()
    // Booked before any gate return, so a later reset or demand never dials ahead of it.
    this.retryAfterUntil = Math.max(this.retryAfterUntil, now + relayDirectorRetryAfterMs(error))
    const hostOffline = isRelayHostOffline(error)
    const credentialRejected = isExplicitCredentialRejection(error)
    if (shouldStayInRecoveryGate(this.recoveryGate, hostOffline, credentialRejected)) {
      this.nextAttemptAt = Math.max(this.nextAttemptAt, this.retryAfterUntil)
      this.holdGate(scheduleRetry)
      return
    }
    const nextGate = nextRecoveryGateForFailure(
      error instanceof PairedE2EEAuthenticationError,
      credentialRejected
    )
    // A failed spare dial is no verdict on the live session beside it: it backs off on its own streak,
    // never ahead of Retry-After, and only refusals reach the session's gates.
    if (dial.spare && !nextGate) {
      const streak = this.failureCount.noteSpareFailure(
        dial.directorRefusal ?? dial.evidence ?? error
      )
      const spareAt = now + this.delays.spareDialDelayMs(streak, error)
      this.nextAttemptAt = Math.max(this.nextAttemptAt, this.retryAfterUntil, spareAt)
      return
    }
    const failureCount = this.failureCount.recordAfterConnection(this.activeRelayConnectedAt, now)
    this.activeRelayConnectedAt = null
    const redial = this.failureCount.noteFailure(hostOffline, error, scheduleRetry)
    // A dial from before a connectivity handoff failed on the old network: the new one gets its
    // single immediate dial (never ahead of Retry-After) instead of this failure's backoff.
    const delay = this.failureCount.staleDial
      ? Math.max(0, this.retryAfterUntil - now)
      : this.evidence.failureDelayMs(hostOffline, failureCount, redial, this.retryAfterUntil - now)
    this.nextAttemptAt = now + delay
    if (nextGate) {
      this.holdGate(scheduleRetry, nextGate)
      return
    }
    if (hostOffline) {
      this.liftGate()
    }
    this.recoveryGate = null
    if (!scheduleRetry) {
      this.retryTimer.clear()
      return
    }
    this.scheduleRetry(delay)
  }

  handleDemand(logical: StableLogicalRpcClient): boolean {
    if (!this.needsRecovery(logical.getState())) {
      return false
    }
    this.restartBackoff()
    return true
  }

  restartBackoff(): void {
    this.reset(true)
    this.retryTimer.forgetPause()
    this.onRetry()
  }

  resetHedgeFailures(): void {
    // The old session can answer while its required lease replacement keeps failing.
    if (!this.rotationPending()) {
      this.failureCount.resetTransportFailures()
    }
  }

  reset(keepCredentialGate = false): void {
    this.failureCount.reset()
    this.resetHedgeFailures()
    if (keepCredentialGate && this.recoveryGate === 'fresh-credential') {
      return
    }
    this.activeRelayConnectedAt = null
    this.nextAttemptAt = this.retryAfterUntil
    this.liftGate()
  }

  clear(): void {
    this.retryTimer.clear()
    this.retryTimer.forgetPause()
    this.reprobe.dropPass()
    this.failureCount.handoffs.dispose()
    this.activeSession = this.activeRelayConnectedAt = null
  }

  private readonly retryCooldown = (): void =>
    this.onRetry(() => this.retryTimer.whenHeld(this.retryCooldown))

  private scheduleRetry(delayMs = Math.max(0, this.nextAttemptAt - this.dependencies.now())): void {
    this.retryTimer.scheduleRetry(delayMs, this.retryCooldown)
  }

  private holdGate(scheduleRetry: boolean, gate = this.recoveryGate): void {
    this.recoveryGate = gate
    this.retryTimer.clear()
    if (scheduleRetry) {
      this.reprobe.schedule()
    }
  }

  private liftGate(): void {
    this.recoveryGate = null
    this.reprobe.reset()
    this.retryTimer.clear()
  }
}
