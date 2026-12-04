import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import {
  countLiveDaemonSessions,
  type ListSessionsResult,
  type ShutdownIfIdleResult
} from '../../protocol/daemon-rpc-contract'
import type { DaemonClient } from '../../transport/client/daemon-client'

// Relay-only legacy daemons emit no PTY exit when their last chat relay ends; recheck, backing off.
export const LEGACY_RELAY_RECHECK_MS = 60_000
export const LEGACY_RELAY_RECHECK_MAX_MS = 30 * 60_000
const RELAY_EXIT_SETTLE_RECHECK_MS = 500
const RELAY_EXIT_RETRY_MS = 1_000
const RELAY_EXIT_RETRY_ATTEMPTS = 3

export function nextLegacyRelayRecheckDelayMs(currentMs: number): number {
  return Math.min(currentMs * 2, LEGACY_RELAY_RECHECK_MAX_MS)
}

export type LegacyClientRetirementOutcome = 'retiring' | 'busy' | 'unsupported' | 'unverifiable'

/**
 * Checks whether an older-protocol daemon has 0 live sessions/relays and, if drained, requests
 * atomic server-side idle retirement via `shutdownIfIdle`.
 */
export async function tryRetireDrainedLegacyClient(
  client: DaemonClient
): Promise<LegacyClientRetirementOutcome> {
  if (client.protocolVersion < CLEAN_DISCONNECT_PROTOCOL_VERSION) {
    return 'unsupported'
  }
  if (!client.isConnected()) {
    return 'unverifiable'
  }
  try {
    const inventory = await client.request<ListSessionsResult>('listSessions', undefined)
    if (countLiveDaemonSessions(inventory) > 0) {
      return 'busy'
    }
    const result = await client.request<ShutdownIfIdleResult>('shutdownIfIdle', undefined)
    return result.retiring ? 'retiring' : 'busy'
  } catch {
    return 'unverifiable'
  }
}

function isRelayExitEvent(raw: unknown): boolean {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    'type' in raw &&
    raw.type === 'event' &&
    'event' in raw &&
    raw.event === 'relayExit'
  )
}

type MonitoredLegacyRelayClient = {
  timer: ReturnType<typeof setTimeout> | null
  nextBackoffMs: number
  postExitRetriesRemaining: number
  inFlight: boolean
  pendingPostExitRecheck: boolean
  removeEventListener: () => void
}

/**
 * Retires adopted older-protocol relay-only daemons once they hold no live relays, mirroring
 * `DaemonDrainedLegacyRetirement` for legacy primary daemons.
 */
export class DrainedLegacyRelayClientRetirement {
  private readonly entries = new Map<DaemonClient, MonitoredLegacyRelayClient>()

  constructor(private readonly onRetired: (client: DaemonClient) => void) {}

  monitor(client: DaemonClient): void {
    if (client.protocolVersion < CLEAN_DISCONNECT_PROTOCOL_VERSION || this.entries.has(client)) {
      return
    }
    const removeEventListener = client.onEvent((raw) => {
      if (isRelayExitEvent(raw)) {
        this.noteRelayExited(client)
      }
    })
    this.entries.set(client, {
      timer: null,
      nextBackoffMs: LEGACY_RELAY_RECHECK_MS,
      postExitRetriesRemaining: 0,
      inFlight: false,
      pendingPostExitRecheck: false,
      removeEventListener
    })
    void this.check(client)
  }

  untrack(client: DaemonClient): void {
    const entry = this.entries.get(client)
    if (!entry) {
      return
    }
    this.clearTimer(entry)
    entry.removeEventListener()
    this.entries.delete(client)
  }

  dispose(): void {
    for (const client of this.entries.keys()) {
      this.untrack(client)
    }
  }

  private clearTimer(entry: MonitoredLegacyRelayClient): void {
    if (entry.timer !== null) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
  }

  private schedule(client: DaemonClient, entry: MonitoredLegacyRelayClient, delayMs: number): void {
    this.clearTimer(entry)
    const timer = setTimeout(() => {
      entry.timer = null
      void this.check(client)
    }, delayMs)
    timer.unref?.()
    entry.timer = timer
  }

  private noteRelayExited(client: DaemonClient): void {
    const entry = this.entries.get(client)
    if (!entry) {
      return
    }
    entry.nextBackoffMs = LEGACY_RELAY_RECHECK_MS
    entry.postExitRetriesRemaining = RELAY_EXIT_RETRY_ATTEMPTS
    if (entry.inFlight) {
      entry.pendingPostExitRecheck = true
      return
    }
    // Wait briefly so the attached child's final relayAck removes the finished relay on the daemon.
    this.schedule(client, entry, RELAY_EXIT_SETTLE_RECHECK_MS)
  }

  private async check(client: DaemonClient): Promise<void> {
    const entry = this.entries.get(client)
    if (!entry) {
      return
    }
    if (!client.isConnected()) {
      this.untrack(client)
      return
    }
    if (entry.inFlight) {
      return
    }
    this.clearTimer(entry)
    entry.inFlight = true
    let outcome: LegacyClientRetirementOutcome = 'unverifiable'
    try {
      outcome = await tryRetireDrainedLegacyClient(client)
    } finally {
      entry.inFlight = false
    }
    if (outcome === 'retiring') {
      this.untrack(client)
      this.onRetired(client)
      client.disconnect()
      return
    }
    if (this.entries.get(client) !== entry || !client.isConnected()) {
      this.untrack(client)
      return
    }
    if (outcome === 'unsupported') {
      this.untrack(client)
      return
    }
    if (entry.pendingPostExitRecheck) {
      entry.pendingPostExitRecheck = false
      this.schedule(client, entry, RELAY_EXIT_SETTLE_RECHECK_MS)
      return
    }
    if (entry.postExitRetriesRemaining > 0) {
      entry.postExitRetriesRemaining -= 1
      this.schedule(client, entry, RELAY_EXIT_RETRY_MS)
      return
    }
    const delayMs = entry.nextBackoffMs
    entry.nextBackoffMs = nextLegacyRelayRecheckDelayMs(delayMs)
    this.schedule(client, entry, delayMs)
  }
}
