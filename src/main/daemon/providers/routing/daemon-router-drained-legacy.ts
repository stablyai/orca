import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonPtyAdapterSubscriptionFanout } from './daemon-pty-adapter-subscription-fanout'
import { DrainedLegacyRetirementMonitor } from './daemon-legacy-idle-retirement'
import type { DaemonRouterRetirement } from './daemon-router-retirement'
import type { DaemonSessionOwnerResolver } from './daemon-session-owner-resolution'

/**
 * Retires individual legacy terminal-host daemons once they own neither PTYs nor chat relays.
 * Keeping an authenticated client open to a drained legacy daemon prevents its own idle timer
 * from ever firing, letting old daemon generations accumulate across upgrades.
 */
export class DaemonDrainedLegacyRetirement {
  private readonly monitor: DrainedLegacyRetirementMonitor<DaemonPtyAdapter>
  private disposed = false

  constructor(
    private readonly current: DaemonPtyAdapter,
    private readonly legacy: DaemonPtyAdapter[],
    private readonly sessionAdapters: ReadonlyMap<string, DaemonPtyAdapter>,
    private readonly retirement: DaemonRouterRetirement,
    private readonly subscriptions: DaemonPtyAdapterSubscriptionFanout,
    private readonly ownerResolver: DaemonSessionOwnerResolver<DaemonPtyAdapter>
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
  }

  dispose(): void {
    this.disposed = true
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

  private detachRetiredAdapter(adapter: DaemonPtyAdapter): void {
    this.monitor.forget(adapter)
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
}
