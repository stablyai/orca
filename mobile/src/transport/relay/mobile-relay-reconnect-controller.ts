import type { MobileRelayRpcSession } from './mobile-relay-rpc-session-contract'
import { MobileE2EEAuthenticationError } from '../encryption/mobile-e2ee-v2-physical-channel'
import { RELAY_STABLE_CONNECTION_MS, RelayRetryDelays } from './mobile-relay-retry-delays'
import { relayDirectorRetryAfterMs } from './mobile-relay-resume-director'
import {
  isExplicitCredentialRejection,
  isRelayHostOffline,
  RelayCredentialEligibility
} from './relay-credential-eligibility'
import type { RelayHostReachability } from './relay-host-reachability'
import { RelayRecoveryEvidence, type RelayRecoveryReporter } from './relay-recovery-evidence'
import { RelayRecoveryFailureCount } from './relay-recovery-failure-count'
import { RelayRetryTimer } from './mobile-relay-retry-timer'
import { RelayGateReprobe } from './mobile-relay-gate-reprobe'
import type { StableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import type { ScheduleTimer } from '../../platform/timer-scheduler'
import type { ConnectionState, ForegroundNudgeReason } from '../connection/connection-state'

type RelayCredentialLease = { expiresAt: number; version: number }

export type RelayReconnectDependencies = {
  now: () => number
  randomBytes: (length: number) => Uint8Array
  setTimer: ScheduleTimer
  clearTimer: typeof clearTimeout
}

type RecoveryGate = 'external-signal' | 'fresh-credential'
// evidence: an earlier refusal in the attempt, when the final error names no verdict, keeps that verdict standing.
type DialOutcome = { evidence?: Error | null }
type RetainableRelaySession = Pick<MobileRelayRpcSession, 'getFailure' | 'notifyForeground'>

export class RelayReconnectController {
  private readonly failureCount = new RelayRecoveryFailureCount(RELAY_STABLE_CONNECTION_MS)
  private readonly evidence = new RelayRecoveryEvidence()
  private activeRelayConnectedAt: number | null = null
  private nextAttemptAt = 0
  // A director Retry-After deadline; a new holder's redial never runs ahead of it.
  private retryAfterUntil = 0
  private activeSession: RetainableRelaySession | null = null
  private recoveryGate: RecoveryGate | null = null
  private readonly reprobe: RelayGateReprobe
  private readonly retryTimer: RelayRetryTimer
  private readonly credentials: RelayCredentialEligibility
  private readonly delays: RelayRetryDelays

  constructor(
    private readonly dependencies: RelayReconnectDependencies,
    private readonly onRetry: (forceReplacement?: boolean) => void,
    onRetryPaused: () => void = () => {}
  ) {
    this.delays = new RelayRetryDelays(dependencies.randomBytes)
    this.retryTimer = new RelayRetryTimer(dependencies, onRetryPaused)
    this.reprobe = new RelayGateReprobe(
      this.retryTimer,
      this.delays,
      () => this.recoveryGate !== null,
      () => this.onRetry(),
      () => this.nextAttemptAt
    )
    this.credentials = new RelayCredentialEligibility(dependencies.now)
  }

  getFailureCount = (): number => this.failureCount.current()

  // Gate reprobes already escalate to 15 min, so only the fast cooldown retry pauses; acquire sends handleDemand.
  setHeld = (held: boolean): void => this.retryTimer.setHeld(held, this.recoveryGate !== null)

  reportRecoveryTo(logical: RelayRecoveryReporter): void {
    this.failureCount.reportTo(logical.setRecoveryAttempt)
    this.evidence.reportTo(logical)
  }

  // The cell named the desktop's state outright; no failure streak to earn.
  assertHostReachability = (reachability: RelayHostReachability): void =>
    this.evidence.assert(reachability)

  handleForeground(logical: StableLogicalRpcClient, wasForeground: boolean): void {
    this.retryTimer.forgetPause()
    if (!wasForeground) {
      // A foreground return probes as an app resume: a live splice answers in one round trip, and a
      // silent one ends inside the short resume budget instead of the tolerant probe window.
      this.activeSession?.notifyForeground('app-resume')
      // Resume resets gated cadence even without clearing the credential gate; reopening must not wait a whole escalated tick.
      this.reprobe.resetCadence()
      this.reset(true)
    } else if (this.recoveryGate === 'external-signal') {
      this.liftGate()
    }
    // Why: revival nudges must honor failure cooldowns even when lease rotation is pending.
    this.onRetry()
  }

  // A network callback may describe a healthy unchanged path; the session watchdog owns probing it.
  handleActiveNudge(logical: StableLogicalRpcClient, reason: ForegroundNudgeReason): void {
    this.retryTimer.forgetPause()
    if (this.recoveryGate === 'external-signal') {
      this.liftGate()
    }
    // Resume restarts the backoff (never past a fresh-credential gate or Retry-After); a real network move does so via handleDemand.
    if (reason === 'app-resume' && this.needsRecovery(logical.getState())) {
      this.reset(true)
    }
    if (
      this.recoveryGate !== 'fresh-credential' &&
      logical.getActivePath() === 'relay' &&
      logical.getState() === 'connected'
    ) {
      return
    }
    this.onRetry()
  }

  handleStateFailure(logical: StableLogicalRpcClient, state: ConnectionState): Error | null {
    if (!this.needsRecovery(state)) {
      return null
    }
    let failure: Error | null = null
    if (logical.getActivePath() === 'relay') {
      failure = this.activeSession?.getFailure() ?? null
      this.activeSession = null
      if (failure) {
        // Why: active relay closes need the same cooldown as failed replacement dials.
        this.registerFailure(failure)
      } else {
        this.activeRelayConnectedAt = null
      }
    }
    this.onRetry()
    return failure
  }

  needsRecovery = (state: ConnectionState): boolean =>
    state !== 'connected' && state !== 'connecting' && state !== 'handshaking'

  suspendActiveRelay(logical: StableLogicalRpcClient): void {
    if (logical.getActivePath() !== 'relay') {
      return
    }
    this.activeSession = null
    this.activeRelayConnectedAt = null
    logical.suspendActiveSession()
  }

  setActiveSession(session: RetainableRelaySession): void {
    // Authenticated relay success disproves the rejection streak.
    this.evidence.clear()
    this.activeSession = session
    this.activeRelayConnectedAt = this.dependencies.now()
    this.nextAttemptAt = 0
    this.retryTimer.forgetPause()
    this.liftGate()
  }

  resetForDirectConnection(): boolean {
    const needsCredentialRefresh =
      this.recoveryGate === 'fresh-credential' || this.credentials.hasRejected()
    this.activeSession = null
    this.activeRelayConnectedAt = null
    // Direct authentication uses the same device registry, so it also clears revocation/reachability evidence.
    this.evidence.clear()
    this.retryTimer.forgetPause()
    if (needsCredentialRefresh) {
      // Keep rejected credentials gated until durable rotation over direct; no relay reprobe is needed while direct lives.
      this.failureCount.reset()
      this.nextAttemptAt = 0
      this.recoveryGate = 'fresh-credential'
      this.reprobe.reset()
      this.retryTimer.clear()
    } else {
      this.reset()
    }
    return needsCredentialRefresh
  }

  // A refreshed or promoted credential supersedes every refused version.
  completeCredentialRefresh(): void {
    this.credentials.clearRejected()
    if (this.recoveryGate === 'fresh-credential') {
      this.evidence.clear()
      this.reset()
    }
  }

  blocksUntilFreshCredential = (): boolean => this.recoveryGate === 'fresh-credential'

  hasDialableCredential(...credentials: (RelayCredentialLease | null | undefined)[]): boolean {
    return this.credentials.hasDialable(...credentials)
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

  // Retry missing credentials slowly so later durable writes can restore access.
  armCredentialReprobe(): void {
    if (this.credentials.hasRejected()) {
      this.holdGate(true, 'fresh-credential')
      return
    }
    if (this.recoveryGate) {
      // Mint a gated tick’s pass token or deferral() would double the intended cadence.
      this.holdGate(true)
      return
    }
    // Missing/expired alone must not force rotation; retry durable reads through plain escalating cooldown.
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

  recordRejectedCredential = (version: number): void => this.credentials.recordRejected(version)

  // Null lets recovery dial now; otherwise the pending timer retries at remainingMs (diagnostics).
  deferral(): { reason: RecoveryGate | 'cooldown' | 'unheld'; remainingMs: number } | null {
    if (this.recoveryGate) {
      // Why: the slow reprobe tick gets exactly one attempt through the gate.
      if (this.reprobe.takePass()) {
        return null
      }
      this.reprobe.schedule()
      return { reason: this.recoveryGate, remainingMs: this.retryTimer.remainingTickMs() }
    }
    if (this.retryTimer.isPaused()) {
      // Direct-path state changes must not dial Relay for a host no screen holds.
      return { reason: 'unheld', remainingMs: 0 }
    }
    if (this.dependencies.now() < this.nextAttemptAt) {
      this.scheduleRetry()
      return { reason: 'cooldown', remainingMs: this.nextAttemptAt - this.dependencies.now() }
    }
    return null
  }

  registerFailure(error: Error | null, scheduleRetry = true, dial: DialOutcome = {}): void {
    // Bank rejection evidence before gated early return, except when a live authenticated relay disproves revocation.
    if (!this.activeSession) {
      this.evidence.record(dial.evidence ?? error)
    }
    const now = this.dependencies.now()
    // Booked before any gate return, so a later reset or demand never dials ahead of it.
    this.retryAfterUntil = Math.max(this.retryAfterUntil, now + relayDirectorRetryAfterMs(error))
    const hostOffline = isRelayHostOffline(error)
    const credentialRejected = isExplicitCredentialRejection(error)
    // A 4404 means the cell accepted the credential, so it leaves the credential gate for the offline retry.
    if (
      (this.recoveryGate === 'fresh-credential' && !hostOffline) ||
      (this.recoveryGate === 'external-signal' && !credentialRejected)
    ) {
      // A director Retry-After still floors the next gated reprobe; then keep slow reprobes running only while active.
      this.nextAttemptAt = Math.max(this.nextAttemptAt, this.retryAfterUntil)
      this.holdGate(scheduleRetry)
      return
    }
    const failureCount = this.failureCount.recordAfterConnection(this.activeRelayConnectedAt, now)
    // Why: only a stable authenticated Relay resets the failure streak.
    this.activeRelayConnectedAt = null
    // Director Retry-After paces overload; HTTP failures carry no relay close code.
    const redial = hostOffline && this.failureCount.claimAttachTimeoutRedial(error)
    const delay = this.delays.failureDelayMs(
      hostOffline,
      failureCount,
      redial,
      this.retryAfterUntil - now
    )
    this.nextAttemptAt = now + delay
    if (error instanceof MobileE2EEAuthenticationError) {
      // E2EE rejection can be transient during credential commit; gate slow reprobes instead of waiting forever for a nudge.
      this.holdGate(scheduleRetry, 'external-signal')
      return
    }
    if (credentialRejected) {
      // Never retry rejected credentials fast; each slow attempt re-reads durable state.
      this.holdGate(scheduleRetry, 'fresh-credential')
      return
    }
    if (hostOffline) {
      // A prior transport timer or gated reprobe must not outlive the known-offline retry.
      this.liftGate()
    }
    this.recoveryGate = null
    if (!scheduleRetry) {
      this.retryTimer.clear()
      return
    }
    this.scheduleRetry(delay)
  }

  retryDelayMs = (minimumMs: number): number | null =>
    this.recoveryGate ? null : Math.max(minimumMs, this.nextAttemptAt - this.dependencies.now())

  // A user action that needs this host (a screen opening it) dials now with a fresh backoff.
  handleDemand(logical: StableLogicalRpcClient): boolean {
    const down = this.needsRecovery(logical.getState())
    if (down) {
      this.restartBackoff()
    }
    return down
  }

  // Restart the backoff now; a dial already in flight books the short first wait when it fails.
  restartBackoff(): void {
    this.reset(true)
    this.retryTimer.forgetPause()
    this.onRetry()
  }

  // keepCredentialGate: nudges and demand never reset past a fresh-credential gate.
  reset(keepCredentialGate = false): void {
    if (keepCredentialGate && this.recoveryGate === 'fresh-credential') {
      // The gate stays, but a 4404 that lifts it later must not inherit the escalated offline streak.
      this.failureCount.reset()
      return
    }
    this.failureCount.reset()
    this.activeRelayConnectedAt = null
    this.nextAttemptAt = this.retryAfterUntil
    this.liftGate()
  }

  clear(): void {
    this.retryTimer.clear()
    this.retryTimer.forgetPause()
    this.reprobe.dropPass()
    this.activeSession = null
    this.activeRelayConnectedAt = null
  }

  private scheduleRetry(delayMs?: number): void {
    const delay = delayMs ?? Math.max(0, this.nextAttemptAt - this.dependencies.now())
    this.retryTimer.scheduleRetry(delay, () => this.onRetry())
  }

  // Keep only slow reprobes under a gate, and no timers while backgrounded/stopped.
  private holdGate(scheduleRetry: boolean, gate = this.recoveryGate): void {
    this.recoveryGate = gate
    this.retryTimer.clear()
    if (scheduleRetry) {
      this.reprobe.schedule()
    }
  }

  // Clear timer/token/cadence with the gate so stale reprobes cannot swallow the next fast retry.
  private liftGate(): void {
    this.recoveryGate = null
    this.reprobe.reset()
    this.retryTimer.clear()
  }
}
