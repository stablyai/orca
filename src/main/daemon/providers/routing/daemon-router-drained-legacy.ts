import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonPtyAdapterSubscriptionFanout } from './daemon-pty-adapter-subscription-fanout'
import type { DaemonRouterRetirement } from './daemon-router-retirement'
import type { DaemonSessionOwnerResolver } from './daemon-session-owner-resolution'

// Relay-only legacy daemons emit no PTY exit when their last chat relay ends; poll at a low cadence.
const RELAY_ONLY_RECHECK_MS = 60_000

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
      if (!this.hasRoutedSession(adapter)) {
        void this.retireAdapter(adapter)
      }
    }
  }

  noteLegacySessionExited(adapter: DaemonPtyAdapter): void {
    if (this.disposed || adapter === this.current || this.hasRoutedSession(adapter)) {
      return
    }
    void this.retireAdapter(adapter)
  }

  /** A close's exit goes only to a client attached to the session; with none coming, recheck now. */
  noteSessionClosed(sessionId: string, adapter: DaemonPtyAdapter): void {
    if (adapter.awaitsExit?.(sessionId) === false) {
      this.noteLegacySessionExited(adapter)
    }
  }

  /**
   * A daemon sends a PTY's exit only to the client attached to it, so a session this client never
   * attached (a previous run's, in a worktree not opened since) ends unseen and keeps its route.
   * A complete inventory that lists it on no daemon is that exit: forget it, then recheck its host.
   * An attached session's exit is left to its event, which can trail the inventory on the stream.
   */
  noteUnlistedSessions(
    isListed: (sessionId: string) => boolean,
    forgetUnlisted: (sessionId: string) => void
  ): void {
    if (this.disposed) {
      return
    }
    let exited: [string, DaemonPtyAdapter][] | undefined
    for (const [sessionId, adapter] of this.sessionAdapters) {
      if (
        adapter !== this.current &&
        !isListed(sessionId) &&
        this.legacy.includes(adapter) &&
        adapter.awaitsExit?.(sessionId) === false
      ) {
        ;(exited ??= []).push([sessionId, adapter])
      }
    }
    for (const [sessionId] of exited ?? []) {
      forgetUnlisted(sessionId)
    }
    for (const adapter of new Set(exited?.map(([, adapter]) => adapter))) {
      this.noteLegacySessionExited(adapter)
    }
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
      !this.hasRoutedSession(adapter) &&
      // A close drops the route before the exit, which trails on the stream; retiring would drop it.
      adapter.awaitsAnyExit?.() !== true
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
    const timer = setTimeout(() => {
      this.relayRecheckTimers.delete(adapter)
      void this.retireAdapter(adapter)
    }, RELAY_ONLY_RECHECK_MS)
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
