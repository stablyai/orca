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
    for (const timer of this.relayRecheckTimers.values()) {
      clearTimeout(timer)
    }
    this.relayRecheckTimers.clear()
  }

  retireAll(): void {
    if (this.disposed) {
      return
    }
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
    const timer = setTimeout(() => {
      this.relayRecheckTimers.delete(adapter)
      void this.retireAdapter(adapter)
    }, RELAY_ONLY_RECHECK_MS)
    timer.unref?.()
    this.relayRecheckTimers.set(adapter, timer)
  }

  private async retireAdapter(adapter: DaemonPtyAdapter): Promise<void> {
    if (!this.isEligibleAdapter(adapter)) {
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
    try {
      // Read-only inventory pre-check avoids fencing busy legacy daemons with requestIdleRetirement.
      const inventory = await adapter.listSessionsAndRelays()
      if (inventory.sessions.length > 0) {
        return
      }
      if (inventory.liveRelays > 0) {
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
      if (result.state !== 'retiring' || this.disposed) {
        return
      }
      this.clearRelayRecheck(adapter)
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
    } catch {
      // Transient IPC/probe errors must never break routing or disconnect a potentially live daemon.
    } finally {
      this.inFlight.delete(adapter)
      if (this.pendingRecheck.delete(adapter)) {
        void this.retireAdapter(adapter)
      }
    }
  }
}
