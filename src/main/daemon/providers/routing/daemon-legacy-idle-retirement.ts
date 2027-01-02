import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import {
  countLiveDaemonSessions,
  type ListSessionsResult,
  type ShutdownIfIdleResult
} from '../../protocol/daemon-rpc-contract'
import type { DaemonClient } from '../../transport/client/daemon-client'

// Recheck drained legacy targets with backoff after live relays, busy refusals, or transient errors.
export const LEGACY_RELAY_RECHECK_MS = 60_000
export const LEGACY_RELAY_RECHECK_MAX_MS = 30 * 60_000

export type ClientIdleRetirementResult =
  | { state: 'retiring' }
  | { state: 'busy'; liveSessions: number | null }
  | { state: 'unverifiable' }

/** Requests atomic server-side idle retirement via `shutdownIfIdle`, reading live counts when refused. */
export async function requestClientIdleRetirement(
  client: DaemonClient
): Promise<ClientIdleRetirementResult> {
  try {
    const result = await client.request<ShutdownIfIdleResult>('shutdownIfIdle', undefined)
    if (result.retiring) {
      return { state: 'retiring' }
    }
    let liveSessions: number | null = null
    try {
      const inventory = await client.request<ListSessionsResult>('listSessions', undefined)
      liveSessions = countLiveDaemonSessions(inventory)
    } catch {
      liveSessions = null
    }
    return { state: 'busy', liveSessions }
  } catch {
    return { state: 'unverifiable' }
  }
}

export type DrainedLegacyInventory = {
  sessions: readonly unknown[]
  liveRelays: number
}

export type DrainedLegacyRetirementHooks<T> = {
  isActive: (target: T) => boolean
  hasRetiredForIdle?: (target: T) => boolean
  canMonitorRecheck?: (target: T) => boolean
  isEligible: (target: T) => boolean
  shouldDefer?: () => boolean
  /** Keep backoff rechecking across active sessions and initial probes (relay-only hosts emit no PTY exits). */
  alwaysMonitorRecheck?: boolean
  listSessionsAndRelays: (target: T) => Promise<DrainedLegacyInventory>
  requestIdleRetirement: (
    target: T
  ) => Promise<{ state: 'retiring' | 'busy' | 'unsupported' | 'unverifiable' }>
  onRetired: (target: T, disposed: boolean) => void
}

/**
 * Shared drained-legacy monitor used by both `DaemonDrainedLegacyRetirement` (primary legacy
 * daemons) and `lazy-relay-daemon-host` (legacy relay-only daemons) with one set of timing and
 * server-fenced `shutdownIfIdle` rules.
 */
export class DrainedLegacyRetirementMonitor<T> {
  private readonly inFlight = new Set<T>()
  private readonly pendingRecheck = new Set<T>()
  private readonly deferred = new Set<T>()
  private readonly relayMonitored = new Set<T>()
  private readonly relayRecheckTimers = new Map<T, ReturnType<typeof setTimeout>>()
  private readonly relayRecheckDelays = new Map<T, number>()
  private disposed = false

  constructor(private readonly hooks: DrainedLegacyRetirementHooks<T>) {}

  dispose(): void {
    this.disposed = true
    this.pendingRecheck.clear()
    this.deferred.clear()
    this.relayMonitored.clear()
    for (const timer of this.relayRecheckTimers.values()) {
      clearTimeout(timer)
    }
    this.relayRecheckTimers.clear()
    this.relayRecheckDelays.clear()
  }

  forget(target: T): void {
    this.clearRelayRecheck(target)
    this.relayRecheckDelays.delete(target)
    this.relayMonitored.delete(target)
    this.deferred.delete(target)
    this.pendingRecheck.delete(target)
  }

  resetBackoff(target: T): void {
    this.relayRecheckDelays.delete(target)
  }

  runDeferred(): void {
    if (this.disposed || this.hooks.shouldDefer?.() === true || this.deferred.size === 0) {
      return
    }
    const targets = [...this.deferred]
    this.deferred.clear()
    for (const target of targets) {
      void this.check(target)
    }
  }

  async check(target: T): Promise<void> {
    if (this.disposed || !this.hooks.isActive(target)) {
      return
    }
    if (this.hooks.hasRetiredForIdle?.(target) === true) {
      this.forget(target)
      this.hooks.onRetired(target, false)
      return
    }
    if (!this.hooks.isEligible(target)) {
      this.maybeRescheduleRelayRecheck(target)
      return
    }
    if (this.hooks.shouldDefer?.() === true) {
      this.deferred.add(target)
      return
    }
    if (this.inFlight.has(target)) {
      this.pendingRecheck.add(target)
      return
    }
    this.clearRelayRecheck(target)
    this.inFlight.add(target)
    if (this.hooks.alwaysMonitorRecheck === true) {
      this.relayMonitored.add(target)
    }
    let retired = false
    try {
      // Read-only inventory pre-check avoids fencing busy legacy daemons with requestIdleRetirement.
      const inventory = await this.hooks.listSessionsAndRelays(target)
      if (inventory.sessions.length > 0) {
        if (this.hooks.alwaysMonitorRecheck !== true) {
          this.relayMonitored.delete(target)
          this.relayRecheckDelays.delete(target)
        }
        return
      }
      if (inventory.liveRelays > 0) {
        this.monitorRecheck(target)
        return
      }
      if (!this.hooks.isEligible(target)) {
        return
      }
      if (this.hooks.shouldDefer?.() === true) {
        this.deferred.add(target)
        return
      }
      // Older v67 relay-only daemons omit liveRelays from listSessions; safety rests on server-side shutdownIfIdle refusal.
      const result = await this.hooks.requestIdleRetirement(target)
      if (result.state !== 'retiring') {
        if (result.state === 'unsupported') {
          this.relayMonitored.delete(target)
          this.relayRecheckDelays.delete(target)
        } else {
          this.monitorRecheck(target)
        }
        return
      }
      retired = true
      this.forget(target)
      this.hooks.onRetired(target, this.disposed)
    } catch {
      // Transient IPC/probe errors must never break routing or disconnect a potentially live daemon.
      this.monitorRecheck(target)
    } finally {
      this.inFlight.delete(target)
      if (!retired) {
        this.maybeRescheduleRelayRecheck(target)
      }
      if (this.pendingRecheck.delete(target)) {
        void this.check(target)
      }
    }
  }

  private clearRelayRecheck(target: T): void {
    const timer = this.relayRecheckTimers.get(target)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.relayRecheckTimers.delete(target)
    }
  }

  private scheduleRelayRecheck(target: T): void {
    if (this.disposed || !this.hooks.isActive(target) || this.relayRecheckTimers.has(target)) {
      return
    }
    const delayMs = this.relayRecheckDelays.get(target) ?? LEGACY_RELAY_RECHECK_MS
    this.relayRecheckDelays.set(target, Math.min(delayMs * 2, LEGACY_RELAY_RECHECK_MAX_MS))
    const timer = setTimeout(() => {
      this.relayRecheckTimers.delete(target)
      void this.check(target)
    }, delayMs)
    timer.unref?.()
    this.relayRecheckTimers.set(target, timer)
  }

  private canMonitor(target: T): boolean {
    return (
      !this.disposed &&
      this.hooks.isActive(target) &&
      (this.hooks.canMonitorRecheck?.(target) ?? true)
    )
  }

  private monitorRecheck(target: T): void {
    if (this.canMonitor(target)) {
      this.relayMonitored.add(target)
    }
  }

  private maybeRescheduleRelayRecheck(target: T): void {
    if (this.relayMonitored.has(target) && this.canMonitor(target)) {
      this.scheduleRelayRecheck(target)
    }
  }
}

/** Builds a drained-legacy monitor for direct `DaemonClient` connections (e.g. older relay-only hosts). */
export function createLegacyClientRetirementMonitor(options: {
  isActive: (client: DaemonClient) => boolean
  onRetired: (client: DaemonClient) => void
}): DrainedLegacyRetirementMonitor<DaemonClient> {
  return new DrainedLegacyRetirementMonitor<DaemonClient>({
    isActive: (client) => options.isActive(client) && client.isConnected(),
    isEligible: (client) =>
      client.protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION && client.isConnected(),
    alwaysMonitorRecheck: true,
    listSessionsAndRelays: async (client) => {
      const result = await client.request<ListSessionsResult>('listSessions', undefined)
      return {
        sessions: result.sessions.filter((session) => session.isAlive),
        liveRelays: countLiveDaemonSessions({ sessions: [], liveRelays: result.liveRelays })
      }
    },
    requestIdleRetirement: (client) => requestClientIdleRetirement(client),
    onRetired: (client) => {
      options.onRetired(client)
      client.disconnect()
    }
  })
}
