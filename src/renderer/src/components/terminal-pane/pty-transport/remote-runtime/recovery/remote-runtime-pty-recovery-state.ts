import type { PtyConnectResult } from '../../pty-transport-types'

import {
  REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS,
  REMOTE_RUNTIME_RECOVERY_DELAYS_MS
} from './remote-runtime-pty-recovery-limits'
import { RemoteRuntimePtyOwnerRefresh } from './remote-runtime-pty-owner-refresh'

import './remote-runtime-pty-control-ready-revivers'

export type RemoteRuntimePtyRecoveryPhase =
  | 'idle'
  | 'recovering'
  | 'backoff'
  | 'disconnected'
  | 'disposed'

// Why: system resume / network online need to advance pending pane backoffs without a second coordinator.
const scheduledRecoveries = new Set<RemoteRuntimePtyRecoveryState>()

export function retryAllRemoteRuntimePtyRecoveriesNow(): number {
  let advanced = 0
  // Why: a synchronous retry failure can schedule the same state again.
  for (const recovery of Array.from(scheduledRecoveries)) {
    if (recovery.retryNow()) {
      advanced += 1
    }
  }
  return advanced
}

export class RemoteRuntimePtyRecoveryState {
  private readonly ownerRefresh = new RemoteRuntimePtyOwnerRefresh()
  protected phase: RemoteRuntimePtyRecoveryPhase = 'idle'
  private epoch = 0
  private attempt = 0
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private deadlineTimer: ReturnType<typeof setTimeout> | null = null
  protected pendingRetry: ((epoch: number) => void) | null = null
  private pendingEpoch: number | null = null
  // Only wall-clock expiry proves spent recovery time; a UI latch cannot authorize fenced-handle reuse (#12683).
  protected deadlineExpired = false
  // One attempt after the cutoff: its failure re-latches instead of running the fast ladder again.
  protected probing = false
  protected settledHealthy = false
  // A probe must not leave a parked retry the latch did not have, or a later wake would fire them all at once.
  protected parkable = true

  constructor(protected readonly onChange?: () => void) {}

  protected changed(): void {
    this.onChange?.()
  }

  get isActive(): boolean {
    return this.phase === 'recovering' || this.phase === 'backoff'
  }

  get currentPhase(): RemoteRuntimePtyRecoveryPhase {
    return this.phase
  }

  get currentEpoch(): number {
    return this.epoch
  }

  get attemptCount(): number {
    return this.attempt
  }

  get autoRecoveryDeadlineExpired(): boolean {
    return this.deadlineExpired
  }

  /** A retry is parked for online/resume/control-ready or a host publish; nothing is in flight. */
  get awaitingExternalTrigger(): boolean {
    return this.phase === 'recovering' && this.pendingRetry !== null && this.retryTimer === null
  }

  get hasOwnerRefresh(): boolean {
    return this.ownerRefresh.retry !== null
  }

  claimOwnerRefresh(epoch: number, retry: (epoch: number) => void) {
    return this.isCurrent(epoch) ? this.ownerRefresh.claim(retry) : null
  }

  parkOwnerRefresh(epoch: number): void {
    const retry = this.ownerRefresh.retry
    if (!this.ownsEpoch(epoch) || !retry) {
      return
    }
    this.ownerRefresh.settle()
    if (this.isActive) {
      this.parkRetryForExternalTrigger(epoch, retry)
    } else {
      this.parkRetryAfterDeadline(retry)
    }
  }

  protected openEpoch(timeoutMs?: number): number {
    this.parkable = true
    this.ownerRefresh.clear()
    this.epoch += 1
    this.attempt = 0
    this.armDeadline(this.epoch, timeoutMs)
    return this.epoch
  }

  begin(): number {
    if (this.phase === 'disposed') {
      return this.epoch
    }
    if (!this.isActive) {
      this.probing = false
      this.openEpoch()
    }
    this.settledHealthy = false
    this.clearRetryTimer()
    this.phase = 'recovering'
    this.changed()
    return this.epoch
  }

  isCurrent(epoch: number): boolean {
    return this.isActive && epoch === this.epoch
  }

  ownsEpoch(epoch: number): boolean {
    return this.phase !== 'disposed' && epoch === this.epoch
  }

  // Why the override: a caller pacing its own repeats (a flapping stream) outranks the per-epoch ladder.
  schedule(epoch: number, retry: (epoch: number) => void, delayOverrideMs?: number): boolean {
    if (!this.isCurrent(epoch)) {
      return false
    }
    this.clearRetryTimer()
    if (this.probing) {
      this.parkRetry(retry)
      this.markDisconnected()
      return true
    }
    this.phase = 'backoff'
    const delayMs =
      delayOverrideMs ??
      REMOTE_RUNTIME_RECOVERY_DELAYS_MS[
        Math.min(this.attempt, REMOTE_RUNTIME_RECOVERY_DELAYS_MS.length - 1)
      ]
    this.attempt += 1
    this.pendingRetry = retry
    this.pendingEpoch = epoch
    const timer = setTimeout(() => {
      if (this.retryTimer !== timer || !this.isCurrent(epoch)) {
        return
      }
      this.retryTimer = null
      this.pendingRetry = null
      this.pendingEpoch = null
      scheduledRecoveries.delete(this)
      this.phase = 'recovering'
      this.changed()
      retry(epoch)
    }, delayMs)
    timer.unref?.()
    this.retryTimer = timer
    scheduledRecoveries.add(this)
    this.changed()
    return true
  }

  // Why: a wait that ends with no liveness evidence arms no timer, so park a retry or online/resume/reconnect find nothing to revive.
  parkRetryForExternalTrigger(epoch: number, retry: (epoch: number) => void): boolean {
    if (!this.isCurrent(epoch) || !this.parkRetry(retry)) {
      return false
    }
    // Why: the phase stays 'recovering', but the pane must now say it waits rather than retries.
    this.changed()
    return true
  }

  // Post-deadline failures park without beginning a new epoch, or silent RPC timeouts would re-arm the window forever.
  parkRetryAfterDeadline(retry: (epoch: number) => void): boolean {
    return this.phase === 'disconnected' && this.parkRetry(retry)
  }

  private parkRetry(retry: (epoch: number) => void): boolean {
    if (this.pendingRetry !== null || !this.parkable) {
      return false
    }
    this.pendingRetry = retry
    this.pendingEpoch = this.epoch
    scheduledRecoveries.add(this)
    return true
  }

  // Why: a one-shot retry whose owner already resolved elsewhere would otherwise survive the cutoff as fake revivable work.
  discardPendingRetry(retry: (epoch: number) => void): void {
    if (this.pendingRetry !== retry) {
      return
    }
    this.clearRetryTimer()
  }

  // Why: resume/online should fire a scheduled or parked retry immediately, not start a new epoch.
  retryNow(): boolean {
    if (this.pendingRetry === null || this.pendingEpoch === null) {
      return false
    }
    // Why: a retry pending while 'recovering' is one parked for an external trigger, with nothing in flight.
    if (this.phase === 'idle' || this.phase === 'disposed') {
      return false
    }
    const retry = this.pendingRetry
    const latched = this.phase === 'disconnected'
    this.clearRetryTimer()
    if (latched) {
      // Why: the deadline only stops auto-retry; an explicit trigger opens a fresh recovery window.
      this.openEpoch()
    }
    const epoch = this.epoch
    this.phase = 'recovering'
    this.changed()
    retry(epoch)
    return true
  }

  markHealthy(result?: PtyConnectResult): void {
    if (this.phase === 'disposed') {
      return
    }
    this.ownerRefresh.clear(result)
    this.deadlineExpired = false
    this.probing = false
    this.settledHealthy = true
    this.clearTimers()
    this.phase = 'idle'
    this.attempt = 0
    this.changed()
  }

  markDisconnected(): void {
    if (this.phase === 'disposed') {
      return
    }
    // Fatal latching stops automatic work but preserves parked retry registration for online/resume/Reconnect, like deadline expiry.
    this.stopRetryTimer()
    this.clearDeadlineTimer()
    this.probing = false
    if (this.pendingRetry === null) {
      scheduledRecoveries.delete(this)
    }
    this.phase = 'disconnected'
    const ownerRetry = this.ownerRefresh.retry
    if (ownerRetry) {
      this.ownerRefresh.settle()
      this.clearRetryTimer()
      this.parkRetry(ownerRetry)
    }
    this.changed()
  }

  cancel(): void {
    if (this.phase === 'disposed') {
      return
    }
    this.ownerRefresh.clear()
    this.deadlineExpired = false
    this.probing = false
    this.settledHealthy = false
    this.epoch += 1
    this.clearTimers()
    this.phase = 'idle'
    this.attempt = 0
    this.changed()
  }

  dispose(): void {
    this.ownerRefresh.clear()
    this.epoch += 1
    this.clearTimers()
    this.phase = 'disposed'
    this.changed()
  }

  protected armDeadline(epoch: number, timeoutMs = REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS): void {
    this.clearDeadlineTimer()
    this.deadlineExpired = false
    const timer = setTimeout(() => {
      if (this.deadlineTimer !== timer || !this.isCurrent(epoch)) {
        return
      }
      this.deadlineTimer = null
      this.deadlineExpired = true
      // Why: the cutoff stops self-initiated retries but must keep the pane revivable by online/resume/reconnect.
      this.markDisconnected()
    }, timeoutMs)
    timer.unref?.()
    this.deadlineTimer = timer
  }

  private clearTimers(): void {
    this.clearRetryTimer()
    this.clearDeadlineTimer()
  }

  private stopRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }

  /** Online and resume reach only registered states; a probe in flight has nothing parked to register it. */
  protected awaitWakeEvidence(): void {
    scheduledRecoveries.add(this)
  }

  protected clearRetryTimer(): void {
    this.stopRetryTimer()
    this.pendingRetry = null
    this.pendingEpoch = null
    scheduledRecoveries.delete(this)
  }

  private clearDeadlineTimer(): void {
    if (this.deadlineTimer) {
      clearTimeout(this.deadlineTimer)
      this.deadlineTimer = null
    }
  }
}
