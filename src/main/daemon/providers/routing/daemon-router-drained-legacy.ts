import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { LegacyDaemonExitProof } from './daemon-legacy-exit-proof'
import { findLegacySessionOwner } from './daemon-router-legacy-owner'
import { TerminalSessionOwnerUnverifiedError } from '../../protocol/daemon-errors'
import type { DaemonPtyAdapterSubscriptionFanout } from './daemon-pty-adapter-subscription-fanout'
import type { DaemonRouterRetirement } from './daemon-router-retirement'
import type { DaemonSessionOwnerResolver } from './daemon-session-owner-resolution'

// Relay-only legacy daemons emit no PTY exit when their last chat relay ends; recheck, backing off.
const RELAY_ONLY_RECHECK_MS = 60_000
const RELAY_ONLY_RECHECK_MAX_MS = 30 * 60_000
/** A hung decision must not hold a refused spawn's retry for long. */
const DECISION_FENCE_MAX_MS = 2_000

/**
 * Retires individual legacy terminal-host daemons once they own neither PTYs nor chat relays.
 * Keeping an authenticated client open to a drained legacy daemon prevents its own idle timer
 * from ever firing, letting old daemon generations accumulate across upgrades.
 */
export class DaemonDrainedLegacyRetirement {
  private readonly inFlight = new Set<DaemonPtyAdapter>()
  private readonly pendingRecheck = new Set<DaemonPtyAdapter>()
  private readonly deferredAfterSpawn = new Set<DaemonPtyAdapter>()
  private readonly relayMonitored = new Set<DaemonPtyAdapter>()
  private readonly relayRecheckTimers = new Map<DaemonPtyAdapter, ReturnType<typeof setTimeout>>()
  private readonly relayRecheckDelays = new Map<DaemonPtyAdapter, number>()
  private disposed = false

  constructor(
    private readonly current: DaemonPtyAdapter,
    private readonly legacy: DaemonPtyAdapter[],
    private readonly sessionAdapters: ReadonlyMap<string, DaemonPtyAdapter>,
    private readonly retirement: DaemonRouterRetirement,
    private readonly subscriptions: DaemonPtyAdapterSubscriptionFanout,
    private readonly ownerResolver: DaemonSessionOwnerResolver<DaemonPtyAdapter>
  ) {}

  dispose(): void {
    this.disposed = true
    this.pendingRecheck.clear()
    this.deferredAfterSpawn.clear()
    this.relayMonitored.clear()
    for (const timer of this.relayRecheckTimers.values()) {
      clearTimeout(timer)
    }
    this.relayRecheckTimers.clear()
    this.relayRecheckDelays.clear()
  }

  /** The legacy owner of an unrouted reattach; see awaitRetiringOwners for daemons deciding retirement. */
  async findLegacyOwner(
    opts: Pick<PtySpawnOptions, 'sessionId' | 'isNewSession' | 'attachOnly'>,
    exitProof: LegacyDaemonExitProof
  ): Promise<DaemonPtyAdapter | undefined> {
    let probedAgain = false
    const owner = await findLegacySessionOwner(
      opts,
      this.current,
      this.legacy,
      exitProof,
      async (unverified) => (probedAgain = await this.awaitRetiringOwners(unverified))
    )
    // A restart or quit during the second probe must not let this router spawn.
    if (probedAgain && (this.disposed || this.retirement.admissionClosed)) {
      throw new TerminalSessionOwnerUnverifiedError(opts.sessionId ?? '')
    }
    return owner
  }

  /**
   * When every legacy daemon an owner lookup could not verify is deciding (or has accepted) idle
   * retirement, waits for those decisions (at most 2 s) and detaches the retired ones, so the lookup can
   * probe again. False, without waiting, when any of them is not retiring or the router is closing, and
   * false after the cap when a decision is still pending.
   */
  private async awaitRetiringOwners(unverified: readonly DaemonPtyAdapter[]): Promise<boolean> {
    const closing = (): boolean => this.disposed || this.retirement.admissionClosed
    const pending: Promise<void>[] = []
    for (const adapter of unverified) {
      const decision = adapter.pendingIdleRetirement?.()
      if (decision) {
        pending.push(decision)
      } else if (adapter.hasRetiredForIdle?.() !== true) {
        return false
      }
    }
    if (closing()) {
      return false
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const bound = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, DECISION_FENCE_MAX_MS)
      timer.unref?.()
    })
    await Promise.race([Promise.allSettled(pending), bound])
    clearTimeout(timer)
    // A decision still pending at the cap would refuse the second probe too.
    if (closing() || unverified.some((adapter) => adapter.pendingIdleRetirement?.())) {
      return false
    }
    this.dropAlreadyRetired()
    return true
  }

  /** Drop legacy adapters whose retirement already completed (including from a handed-off router). */
  dropAlreadyRetired(): void {
    if (this.disposed) {
      return
    }
    for (const adapter of this.legacy.slice()) {
      if (adapter.hasRetiredForIdle?.() === true) {
        this.detachRetiredAdapter(adapter)
      }
    }
  }

  retireAll(): void {
    if (this.disposed) {
      return
    }
    this.dropAlreadyRetired()
    for (const adapter of this.legacy) {
      this.relayRecheckDelays.delete(adapter)
      if (!this.hasRoutedSession(adapter)) {
        void this.retireAdapter(adapter)
      }
    }
  }

  noteLegacySessionExited(adapter: DaemonPtyAdapter): void {
    this.relayRecheckDelays.delete(adapter)
    if (this.disposed || adapter === this.current || this.hasRoutedSession(adapter)) {
      return
    }
    void this.retireAdapter(adapter)
  }

  /** Re-run retirement checks that were deferred while a router spawn was in flight. */
  noteSpawnsDrained(): void {
    if (this.disposed || this.retirement.spawnInFlight > 0 || this.deferredAfterSpawn.size === 0) {
      return
    }
    const deferred = [...this.deferredAfterSpawn]
    this.deferredAfterSpawn.clear()
    for (const adapter of deferred) {
      void this.retireAdapter(adapter)
    }
  }

  private hasRoutedSession(adapter: DaemonPtyAdapter): boolean {
    for (const routed of this.sessionAdapters.values()) {
      if (routed === adapter) {
        return true
      }
    }
    return false
  }

  private isEligibleAdapter(adapter: DaemonPtyAdapter): boolean {
    return (
      !this.disposed &&
      adapter !== this.current &&
      this.legacy.includes(adapter) &&
      adapter.protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION &&
      typeof adapter.listSessionsAndRelays === 'function' &&
      typeof adapter.requestIdleRetirement === 'function' &&
      !this.retirement.admissionClosed &&
      !this.hasRoutedSession(adapter)
    )
  }

  private clearRelayRecheck(adapter: DaemonPtyAdapter): void {
    const timer = this.relayRecheckTimers.get(adapter)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.relayRecheckTimers.delete(adapter)
    }
  }

  private scheduleRelayRecheck(adapter: DaemonPtyAdapter): void {
    if (this.disposed || !this.legacy.includes(adapter) || this.relayRecheckTimers.has(adapter)) {
      return
    }
    const delayMs = this.relayRecheckDelays.get(adapter) ?? RELAY_ONLY_RECHECK_MS
    this.relayRecheckDelays.set(adapter, Math.min(delayMs * 2, RELAY_ONLY_RECHECK_MAX_MS))
    const timer = setTimeout(() => {
      this.relayRecheckTimers.delete(adapter)
      void this.retireAdapter(adapter)
    }, delayMs)
    timer.unref?.()
    this.relayRecheckTimers.set(adapter, timer)
  }

  private maybeRescheduleRelayRecheck(adapter: DaemonPtyAdapter): void {
    if (
      !this.disposed &&
      this.relayMonitored.has(adapter) &&
      this.legacy.includes(adapter) &&
      !this.hasRoutedSession(adapter)
    ) {
      this.scheduleRelayRecheck(adapter)
    }
  }

  private detachRetiredAdapter(adapter: DaemonPtyAdapter): void {
    this.clearRelayRecheck(adapter)
    this.relayRecheckDelays.delete(adapter)
    this.relayMonitored.delete(adapter)
    this.deferredAfterSpawn.delete(adapter)
    const index = this.legacy.indexOf(adapter)
    if (index !== -1) {
      this.legacy.splice(index, 1)
    }
    this.subscriptions.dropAdapter(adapter)
    this.ownerResolver.dropProvider(adapter)
    void Promise.resolve()
      .then(() => adapter.disconnectOnly())
      .catch(() => undefined)
  }

  private async retireAdapter(adapter: DaemonPtyAdapter): Promise<void> {
    if (this.disposed || adapter === this.current || !this.legacy.includes(adapter)) {
      return
    }
    if (adapter.hasRetiredForIdle?.() === true) {
      this.detachRetiredAdapter(adapter)
      return
    }
    if (!this.isEligibleAdapter(adapter)) {
      this.maybeRescheduleRelayRecheck(adapter)
      return
    }
    if (this.retirement.spawnInFlight > 0) {
      this.deferredAfterSpawn.add(adapter)
      return
    }
    if (this.inFlight.has(adapter)) {
      this.pendingRecheck.add(adapter)
      return
    }
    this.clearRelayRecheck(adapter)
    this.inFlight.add(adapter)
    let retired = false
    try {
      // Read-only inventory pre-check avoids fencing busy legacy daemons with requestIdleRetirement.
      const inventory = await adapter.listSessionsAndRelays()
      if (inventory.sessions.length > 0) {
        this.relayMonitored.delete(adapter)
        return
      }
      if (inventory.liveRelays > 0) {
        this.relayMonitored.add(adapter)
        this.scheduleRelayRecheck(adapter)
        return
      }
      if (!this.isEligibleAdapter(adapter)) {
        return
      }
      if (this.retirement.spawnInFlight > 0) {
        this.deferredAfterSpawn.add(adapter)
        return
      }
      // Server-side shutdownIfIdle atomically re-verifies 0 PTYs, 0 relays, 0 in-flight spawns, and 1 client.
      // The adapter records it in this same turn, so a spawn that starts after the check above sees it.
      const result = await adapter.requestIdleRetirement()
      if (result.state !== 'retiring') {
        return
      }
      retired = true
      if (this.disposed) {
        // The daemon already accepted retirement before handoff; close our client socket cleanly.
        void Promise.resolve()
          .then(() => adapter.disconnectOnly())
          .catch(() => undefined)
        return
      }
      this.detachRetiredAdapter(adapter)
    } catch {
      // Transient IPC/probe errors must never break routing or disconnect a potentially live daemon.
    } finally {
      this.inFlight.delete(adapter)
      if (!retired) {
        this.maybeRescheduleRelayRecheck(adapter)
      }
      if (this.pendingRecheck.delete(adapter)) {
        void this.retireAdapter(adapter)
      }
    }
  }
}
