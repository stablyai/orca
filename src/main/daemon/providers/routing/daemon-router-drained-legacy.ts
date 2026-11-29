import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonPtyAdapterSubscriptionFanout } from './daemon-pty-adapter-subscription-fanout'
import type { DaemonRouterRetirement } from './daemon-router-retirement'
import type { DaemonSessionOwnerResolver } from './daemon-session-owner-resolution'

/**
 * Retires individual legacy terminal-host daemons once they own neither PTYs nor chat relays.
 * Keeping an authenticated client open to a drained legacy daemon prevents its own idle timer
 * from ever firing, letting old daemon generations accumulate across upgrades.
 */
export class DaemonDrainedLegacyRetirement {
  private readonly inFlight = new Set<DaemonPtyAdapter>()
  private readonly pendingRecheck = new Set<DaemonPtyAdapter>()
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

  private hasRoutedSession(adapter: DaemonPtyAdapter): boolean {
    for (const routed of this.sessionAdapters.values()) {
      if (routed === adapter) {
        return true
      }
    }
    return false
  }

  private canCheckAdapter(adapter: DaemonPtyAdapter): boolean {
    return (
      !this.disposed &&
      adapter !== this.current &&
      this.legacy.includes(adapter) &&
      adapter.protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION &&
      typeof adapter.listSessionsAndRelays === 'function' &&
      typeof adapter.requestIdleRetirement === 'function' &&
      !this.retirement.admissionClosed &&
      this.retirement.spawnInFlight === 0 &&
      !this.hasRoutedSession(adapter)
    )
  }

  private async retireAdapter(adapter: DaemonPtyAdapter): Promise<void> {
    if (!this.canCheckAdapter(adapter)) {
      return
    }
    if (this.inFlight.has(adapter)) {
      this.pendingRecheck.add(adapter)
      return
    }
    this.inFlight.add(adapter)
    try {
      // Read-only inventory pre-check avoids fencing busy legacy daemons with requestIdleRetirement.
      const inventory = await adapter.listSessionsAndRelays()
      if (inventory.sessions.length > 0 || inventory.liveRelays > 0) {
        return
      }
      if (!this.canCheckAdapter(adapter)) {
        return
      }
      // Server-side shutdownIfIdle atomically re-verifies 0 PTYs, 0 relays, 0 in-flight spawns, and 1 client.
      const result = await adapter.requestIdleRetirement()
      if (result.state !== 'retiring' || this.disposed) {
        return
      }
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
      if (this.pendingRecheck.delete(adapter) && this.canCheckAdapter(adapter)) {
        void this.retireAdapter(adapter)
      }
    }
  }
}
