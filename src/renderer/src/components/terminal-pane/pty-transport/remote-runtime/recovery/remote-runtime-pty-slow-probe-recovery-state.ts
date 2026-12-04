import { REMOTE_RUNTIME_SLOW_PROBE_BUDGET_MS } from './remote-runtime-pty-recovery-limits'
import {
  endRemoteRuntimePtyHostSlowRetry,
  hostSlowRetryStands,
  noteRemoteRuntimePtyHostAnswered,
  restartRemoteRuntimePtyHostSlowRetry,
  syncRemoteRuntimePtyHostSlowRetry,
  type HostSlowRetryStatus,
  type RemoteRuntimePtySlowRetry
} from './remote-runtime-pty-host-slow-retry'
import { RemoteRuntimePtyRecoveryState } from './remote-runtime-pty-recovery-state'

/** Pane recovery that, once its window is spent, is probed by its host's slow retry instead of waiting for a trigger. */
export class RemoteRuntimePtySlowProbeRecoveryState extends RemoteRuntimePtyRecoveryState {
  constructor(
    onChange: (() => void) | undefined,
    private readonly slowRetry: RemoteRuntimePtySlowRetry
  ) {
    super(onChange)
  }

  protected override changed(): void {
    // Why first: the pane's own listener reports whether the host's slow retry still stands behind it.
    syncRemoteRuntimePtyHostSlowRetry(this.slowRetry.hostId, this)
    super.changed()
  }

  get isProbingAfterDeadline(): boolean {
    return this.probing && this.isActive
  }

  /** The latch still has the host's slow retry behind it, so the pane is not waiting on the user. */
  get hasSlowRetry(): boolean {
    return hostSlowRetryStands(this.slowRetry.hostId, this.slowRetryStatus)
  }

  get slowRetryStatus(): HostSlowRetryStatus {
    if (this.phase === 'disposed' || this.phase === 'idle') {
      return this.phase === 'idle' && this.settledHealthy ? 'recovered' : 'gone'
    }
    if (this.isProbingAfterDeadline) {
      return 'probing'
    }
    return this.phase === 'disconnected' && this.deadlineExpired && this.slowRetry.canProbe()
      ? 'latched'
      : 'active'
  }

  probeAfterDeadline(): boolean {
    if (this.slowRetryStatus !== 'latched') {
      return false
    }
    const parked = this.pendingRetry
    const retry = parked ?? this.slowRetry.replay
    this.clearRetryTimer()
    const epoch = this.openEpoch(REMOTE_RUNTIME_SLOW_PROBE_BUDGET_MS)
    this.parkable = parked !== null
    this.probing = true
    // Why: the window stays spent, so a failed probe re-latches as the same outage.
    this.deadlineExpired = true
    this.phase = 'recovering'
    this.awaitWakeEvidence()
    this.changed()
    retry(epoch)
    return true
  }

  /** Wake evidence or Reconnect outranks a probe in flight: it becomes the first attempt of a full window. */
  promoteProbe(): boolean {
    if (!this.isProbingAfterDeadline) {
      return false
    }
    this.probing = false
    this.parkable = true
    this.armDeadline(this.currentEpoch)
    restartRemoteRuntimePtyHostSlowRetry(this.slowRetry.hostId)
    this.changed()
    return true
  }

  override retryNow(): boolean {
    const promoted = this.promoteProbe()
    if (this.phase === 'disconnected') {
      // Why: an outside trigger opens a full window, so the host's cadence and give-up budget start over.
      restartRemoteRuntimePtyHostSlowRetry(this.slowRetry.hostId)
    }
    return super.retryNow() || promoted
  }

  /** Ends a probe in flight without an answer; the next tick tries again. */
  abandonProbe(): void {
    if (this.isProbingAfterDeadline) {
      this.markDisconnected()
    }
  }

  /** The host answered a probe, attached or not, so its other latched panes are tried without the slow wait. */
  hostAnswered(): void {
    noteRemoteRuntimePtyHostAnswered(this.slowRetry.hostId)
  }

  /** The host refused this client, so none of its panes is probed again until an outside trigger. */
  endHostSlowRetry(): void {
    endRemoteRuntimePtyHostSlowRetry(this.slowRetry.hostId)
    this.abandonProbe()
  }

  /** The host's slow retry ended or resumed, so the pane re-reports whether its latch is final. */
  slowRetryStandingChanged(): void {
    this.onChange?.()
  }
}
