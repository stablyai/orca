import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { isDaemonEndpointGoneError } from '../../protocol/daemon-errors'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DrainedLegacyRetirementMonitor } from './daemon-legacy-idle-retirement'
import { LegacyDaemonExitProof } from './daemon-legacy-exit-proof'

export type DrainedLegacyCoordinator = {
  readonly spawnInFlight: number
  readonly admissionClosed: boolean
}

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
    private readonly sessionOwners: ReadonlyMap<string, unknown>,
    private readonly retirement: DrainedLegacyCoordinator,
    private readonly dropAdapter: (adapter: DaemonPtyAdapter) => void,
    private readonly sweepMissedExits = false
  ) {
    const exitProof = sweepMissedExits ? new LegacyDaemonExitProof() : undefined
    this.monitor = new DrainedLegacyRetirementMonitor<DaemonPtyAdapter>({
      isActive: (adapter) => adapter !== this.current && this.legacy.includes(adapter),
      hasRetiredForIdle: (adapter) => adapter.hasRetiredForIdle?.() === true,
      canMonitorRecheck: (adapter) => this.canCheck(adapter),
      alwaysMonitorRecheck: sweepMissedExits,
      isEligible: (adapter) => this.isEligibleAdapter(adapter),
      shouldDefer: () => this.retirement.spawnInFlight > 0,
      listSessionsAndRelays: (adapter) => adapter.listSessionsAndRelays(),
      requestIdleRetirement: (adapter) => adapter.requestIdleRetirement(),
      onProbeError: (adapter, error) => {
        if (
          this.legacy.includes(adapter) &&
          isDaemonEndpointGoneError(error) &&
          exitProof?.hasExited(adapter)
        ) {
          this.detachRetiredAdapter(adapter)
        }
      },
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
    for (const adapter of this.legacy.slice()) {
      this.monitor.resetBackoff(adapter)
      if (this.canCheck(adapter)) {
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

  private canCheck(adapter: DaemonPtyAdapter): boolean {
    // A missed exit can leave a stale route. Inventory and the server still guard live sessions.
    return this.sweepMissedExits || !this.hasRoutedSession(adapter)
  }

  private hasRoutedSession(adapter: DaemonPtyAdapter): boolean {
    for (const routed of this.sessionOwners.values()) {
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
      this.canCheck(adapter)
    )
  }

  private detachRetiredAdapter(adapter: DaemonPtyAdapter): void {
    this.monitor.forget(adapter)
    const index = this.legacy.indexOf(adapter)
    if (index !== -1) {
      this.legacy.splice(index, 1)
    }
    this.dropAdapter(adapter)
    void Promise.resolve()
      .then(() => adapter.disconnectOnly())
      .catch(() => undefined)
  }
}
