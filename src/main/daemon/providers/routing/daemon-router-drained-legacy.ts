import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonPtyAdapterSubscriptionFanout } from './daemon-pty-adapter-subscription-fanout'
import { DrainedLegacyRetirementMonitor } from './daemon-legacy-idle-retirement'
import { supportsLegacyDaemonExitProof } from './daemon-legacy-exit-proof'
import type { DaemonRouterRetirement } from './daemon-router-retirement'
import type { DaemonSessionOwnerResolver } from './daemon-session-owner-resolution'

/**
 * Retires individual legacy terminal-host daemons once they own neither PTYs nor chat relays.
 * Keeping an authenticated client open to a drained legacy daemon prevents its own idle timer
 * from ever firing, letting old daemon generations accumulate across upgrades.
 */
export class DaemonDrainedLegacyRetirement {
  private readonly monitor: DrainedLegacyRetirementMonitor<DaemonPtyAdapter>
  private readonly retainedUnsubscribers = new Map<DaemonPtyAdapter, () => void>()
  private disposed = false

  constructor(
    private readonly current: DaemonPtyAdapter,
    private readonly legacy: DaemonPtyAdapter[],
    private readonly sessionAdapters: ReadonlyMap<string, DaemonPtyAdapter>,
    private readonly retirement: DaemonRouterRetirement,
    private readonly subscriptions: DaemonPtyAdapterSubscriptionFanout,
    private readonly ownerResolver: DaemonSessionOwnerResolver<DaemonPtyAdapter>,
    private readonly onLegacyRetainedForChats?: (adapter: DaemonPtyAdapter) => void
  ) {
    this.monitor = new DrainedLegacyRetirementMonitor<DaemonPtyAdapter>({
      isActive: (adapter) => adapter !== this.current && this.legacy.includes(adapter),
      hasRetiredForIdle: (adapter) => adapter.hasRetiredForIdle?.() === true,
      canMonitorRecheck: (adapter) => !this.hasRoutedSession(adapter),
      isEligible: (adapter) => this.isEligibleAdapter(adapter),
      shouldDefer: () => this.retirement.spawnInFlight > 0,
      listSessionsAndRelays: (adapter) => adapter.listSessionsAndRelays(),
      requestIdleRetirement: (adapter) => adapter.requestIdleRetirement(),
      onRetired: (adapter, disposed) => {
        if (disposed || this.disposed) {
          // The daemon already accepted retirement before handoff; close our client socket cleanly.
          void Promise.resolve()
            .then(() => adapter.disconnectOnly())
            .catch(() => undefined)
          return
        }
        this.detachRetiredAdapter(adapter)
      }
    })
    for (const adapter of this.legacy.slice()) {
      if (adapter.isRetainedForChats?.()) {
        this.detachRetiredAdapter(adapter, true)
        continue
      }
      if (typeof adapter.onLegacyReleased === 'function') {
        this.retainedUnsubscribers.set(
          adapter,
          adapter.onLegacyReleased((retained) => this.detachRetiredAdapter(adapter, retained))
        )
      }
    }
  }

  dispose(): void {
    this.disposed = true
    for (const unsubscribe of this.retainedUnsubscribers.values()) {
      unsubscribe()
    }
    this.retainedUnsubscribers.clear()
    this.monitor.dispose()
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
      this.monitor.resetBackoff(adapter)
      if (!this.hasRoutedSession(adapter)) {
        void this.monitor.check(adapter)
      }
    }
  }

  noteLegacySessionExited(adapter: DaemonPtyAdapter): void {
    this.monitor.resetBackoff(adapter)
    if (this.disposed || adapter === this.current || this.hasRoutedSession(adapter)) {
      return
    }
    void this.monitor.check(adapter)
  }

  /** Re-run retirement checks that were deferred while a router spawn was in flight. */
  noteSpawnsDrained(): void {
    this.monitor.runDeferred()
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
      supportsLegacyDaemonExitProof() &&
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

  forget(adapter: DaemonPtyAdapter): void {
    this.retainedUnsubscribers.get(adapter)?.()
    this.retainedUnsubscribers.delete(adapter)
    this.monitor.forget(adapter)
  }

  private detachRetiredAdapter(adapter: DaemonPtyAdapter, retained?: boolean): void {
    this.forget(adapter)
    const index = this.legacy.indexOf(adapter)
    if (index !== -1) {
      this.legacy.splice(index, 1)
    }
    this.subscriptions.dropAdapter(adapter)
    this.ownerResolver.dropProvider(adapter, retained !== undefined)
    if (retained && this.onLegacyRetainedForChats) {
      this.onLegacyRetainedForChats(adapter)
      return
    }
    void Promise.resolve()
      .then(() => adapter.disconnectOnly())
      .catch(() => undefined)
  }
}
