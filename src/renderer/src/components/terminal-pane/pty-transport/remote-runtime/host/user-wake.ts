import { isWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import type { BoundTerminal } from '../attachment/bound-terminal'
import { isHostSleptTerminal } from '../attachment/host-slept-terminals'
import type { RemoteRuntimePtyRecoveryState } from '../recovery/remote-runtime-pty-recovery-state'

/** What a call says of who asked, for a relayed WSL host. */
export type RelayedCallTags = { wake?: true; personAsked?: true; background?: true }

/** The user asked for a lost terminal back, by a key, a reveal or Reconnect. Recovery alone never wakes a slept terminal or a stopped WSL host. */
export class UserWake {
  private requested = false
  private askedReconnect = false
  // A new open over a recovering pane may be the user's or the pane's own, so it claims neither.
  private reopened = false
  private stopWhenRefused = false
  private activated = false
  // Set only when the host slept that terminal: only its successor gets the held keys.
  private sleptHandle: string | null = null

  constructor(
    private readonly environmentId: string,
    private readonly tabId: string | undefined,
    private readonly bound: Pick<BoundTerminal, 'handle' | 'ended' | 'destroyed'>,
    private readonly recovery: Pick<
      RemoteRuntimePtyRecoveryState,
      'currentPhase' | 'isActive' | 'awaitingExternalTrigger' | 'retryNow'
    >
  ) {}

  get isRequested(): boolean {
    return this.requested
  }

  /** The user waits for an answer: a refusal ends the attempt rather than retry for minutes. */
  get stopsWhenRefused(): boolean {
    return this.stopWhenRefused
  }

  /** A terminal the host names from now on is the woken one, however its handle arrives. */
  get hasActivated(): boolean {
    return this.activated
  }

  startedFrom(handle: string): boolean {
    return this.sleptHandle === handle
  }

  /** Only the user wakes a host; only their Reconnect may also reconnect one that went down, as Connect does. */
  callTags(automatic: boolean): RelayedCallTags {
    if (this.askedReconnect) {
      return { wake: true, personAsked: true }
    }
    if (this.requested) {
      return { wake: true }
    }
    return automatic && !this.reopened ? { background: true } : {}
  }

  ask(from: 'key' | 'reveal' | 'reconnect'): void {
    if (
      this.bound.destroyed ||
      this.bound.ended ||
      this.recovery.currentPhase === 'idle' ||
      !isWebTerminalSurfaceTabId(this.tabId ?? '')
    ) {
      return
    }
    this.askedReconnect ||= from === 'reconnect'
    // Why not a key: stopping at each refusal would flap the banner while the user types.
    this.stopWhenRefused ||=
      this.askedReconnect || (from === 'reveal' && this.recovery.currentPhase === 'disconnected')
    // Why the edge only: one wake per gesture; a retry per key would cancel backoff and flap the banner.
    if (this.requested) {
      return
    }
    // Why before the retry: it reads this at once.
    this.requested = true
    if (this.bound.handle && isHostSleptTerminal(this.environmentId, this.bound.handle)) {
      this.sleptHandle = this.bound.handle
    }
    if (!this.recovery.retryNow()) {
      this.spendWithoutAttempt()
    }
  }

  noteReconnect(): void {
    this.askedReconnect = true
    this.stopWhenRefused = true
  }

  noteReopened(): void {
    this.reopened ||= this.recovery.currentPhase !== 'idle'
  }

  noteActivation(): void {
    this.activated ||= this.requested
  }

  forgetActivation(): void {
    this.activated = false
  }

  /** Once a terminal binds or recovery settles; a leftover wake would wake the next sleep. */
  spend(): void {
    this.requested = false
    this.askedReconnect = false
    this.reopened = false
    this.stopWhenRefused = false
    this.activated = false
    this.sleptHandle = null
  }

  /** With no attempt running or due to carry it, a wake would linger until some reconnect much later. */
  spendWithoutAttempt(): void {
    if (!this.recovery.isActive || this.recovery.awaitingExternalTrigger) {
      this.spend()
    }
  }
}
