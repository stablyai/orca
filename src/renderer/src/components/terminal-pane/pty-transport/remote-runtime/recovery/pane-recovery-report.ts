import type { PtyRecoveryCause, PtyTransportRecoveryState } from '../../pty-transport-types'
import type { BoundTerminal } from '../attachment/bound-terminal'
import type { PaneOpenings } from '../attachment/pane-openings'
import type { StreamLink } from '../attachment/stream-link'
import type { PaneHostCalls } from '../host/pane-host-calls'
import type { NoProcessPark } from './no-process-park'
import type { RemoteRuntimePtyRecoveryState } from './remote-runtime-pty-recovery-state'

type PaneRecoveryReportDeps = {
  bound: Pick<BoundTerminal, 'connected' | 'connecting' | 'ended' | 'destroyed'>
  openings: Pick<PaneOpenings, 'callbacks'>
  streamLink: Pick<StreamLink, 'isReady'>
  hostCalls: Pick<PaneHostCalls, 'failure'>
  recovery: Pick<
    RemoteRuntimePtyRecoveryState,
    | 'currentPhase'
    | 'currentEpoch'
    | 'attemptCount'
    | 'isActive'
    | 'hasOwnerRefresh'
    | 'awaitingExternalTrigger'
  >
  noProcessPark: Pick<NoProcessPark, 'isActive'>
  isOwnerChangeShown: () => boolean
}

/** What the pane says about its connection: the state, why it is so, and what it waits for. */
export class PaneRecoveryReport {
  private lastStateKey = ''
  private cause: PtyRecoveryCause | null = null
  // Why: the pane's retry is waiting on the user's SSH sign-in, not on a lost link.
  private awaitingSshSignIn = false

  constructor(private readonly deps: PaneRecoveryReportDeps) {}

  get isAwaitingSshSignIn(): boolean {
    return this.awaitingSshSignIn
  }

  state(): PtyTransportRecoveryState {
    const { bound, streamLink, hostCalls, recovery, noProcessPark } = this.deps
    const phase = bound.destroyed
      ? 'disposed'
      : bound.ended
        ? 'ended'
        : recovery.currentPhase === 'recovering'
          ? 'recovering'
          : recovery.currentPhase === 'backoff'
            ? 'backoff'
            : recovery.currentPhase === 'disconnected'
              ? 'disconnected'
              : bound.connecting
                ? 'connecting'
                : bound.connected && streamLink.isReady
                  ? 'connected'
                  : 'offline'
    const ownership =
      (recovery.isActive && recovery.hasOwnerRefresh) || this.deps.isOwnerChangeShown()
    const awaitingSignIn =
      this.awaitingSshSignIn &&
      (phase === 'recovering' || phase === 'backoff' || phase === 'disconnected')
    return {
      phase,
      epoch: recovery.currentEpoch,
      attempt: recovery.attemptCount,
      ...(this.cause && recovery.currentPhase !== 'idle' ? { cause: this.cause } : {}),
      ...(recovery.awaitingExternalTrigger ? { waiting: true as const } : {}),
      ...(noProcessPark.isActive ? { waitReason: 'no-pty' as const } : {}),
      ...(hostCalls.failure && phase === 'disconnected' ? { failure: hostCalls.failure } : {}),
      ...(ownership
        ? { reason: 'ownership' as const }
        : awaitingSignIn
          ? { reason: 'ssh-sign-in' as const }
          : {})
    }
  }

  /** Tells the pane its state; one it was told last is repeated only when forced. */
  announce(force = false): void {
    const state = this.state()
    const key = `${state.phase}:${state.epoch}:${state.attempt}:${state.reason ?? ''}:${state.cause ?? ''}:${state.waiting ?? ''}:${state.waitReason ?? ''}:${state.failure ?? ''}`
    if (!force && key === this.lastStateKey) {
      return
    }
    this.lastStateKey = key
    this.deps.openings.callbacks.onRecoveryStateChange?.(state)
  }

  setAwaitingSshSignIn(next: boolean): void {
    if (this.awaitingSshSignIn !== next) {
      this.awaitingSshSignIn = next
      this.announce()
    }
  }

  /** Announces nothing: the recovery that ends here announces its own new phase. */
  forgetSshSignIn(): void {
    this.awaitingSshSignIn = false
  }

  /** Announces nothing: what follows from the cause does. */
  noteCause(cause: PtyRecoveryCause | null): void {
    this.cause = cause
  }
}
