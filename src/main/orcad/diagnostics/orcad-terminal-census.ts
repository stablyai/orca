import type { OrcadTerminalCensus } from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { DaemonPtyAdapter } from '../../daemon/providers/adapter/daemon-pty-adapter'
import { PROVIDER_RELAY_PROTOCOL_VERSION } from '../../daemon/protocol/daemon-provider-relay-protocol'
import {
  getAllDaemonAdapters,
  listEveryDaemonGeneration,
  type DaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-routing'
import {
  countInProcessTerminals,
  getDaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { heldNewerDaemonGenerations } from '../../daemon/providers/routing/daemon-newer-protocol-hold'
import { newerDaemonRelayProbes } from '../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import {
  providerRelaySpawnRevision,
  providerRelayStartsCovered,
  providerRelayUncoveredStarts
} from '../../provider-relay/provider-relay-ownership'
import { remainingDaemonRequestTimeoutMs } from '../../daemon/launch/daemon-request-deadline'
import {
  countOutstandingOrcadRelays,
  isSameRelayStart,
  listOrcadRelays
} from '../daemon/orcad-finished-relays'

export const ORCAD_DAEMON_CENSUS_BUDGET_MS = 5_000

/** Receives the reason a census is unverifiable: the one check that failed. */
type Report = (reason: string) => void

const BUDGET_REASON = 'budget spent or aborted'
const NO_PROVIDER_REASON = 'no daemon provider'
const PROVIDER_REASON = 'provider does not inventory the current daemon'
const HELD_REASON = 'held newer generation missing or unreadable'
const SET_CHANGED_REASON = 'provider, adapters or held set changed'
const IDENTITY_CHANGED_REASON = 'daemon identity changed'
const HELD_IDENTITY_CHANGED_REASON = 'held newer generation identity changed'
const SPAWN_PENDING_REASON = 'relay spawn pending'
const SPAWNED_DURING_ZERO_REASON = 'relay spawned during a zero count'
const IN_PROCESS_REASON = 'in-process terminal count unavailable'

const UNVERIFIABLE: OrcadTerminalCensus = {
  liveSessions: null,
  startedSinceActivation: null,
  daemonProtocolVersion: null,
  inProcessSessions: null
}

/** A diagnostic must never change the census, so a throwing reporter is ignored. */
function reportUnverifiable(report: Report | undefined, reason: string): void {
  try {
    report?.(reason)
  } catch {
    // Logging failures do not alter the census result or the clients it releases.
  }
}

let lastUnverifiableReason: string | null = null

function logUnverifiableCensus(reason: string): void {
  if (reason !== lastUnverifiableReason) {
    console.warn(`[orcad] Terminal census unverifiable: ${reason}`)
    // Recorded only once the warning went out, so a sink that throws is tried again.
    lastUnverifiableReason = reason
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function readInstalledGeneration(
  adapter: DaemonPtyAdapter,
  deadlineMs: number,
  signal: AbortSignal
) {
  const inventory = await adapter.listSessionsAndRelays({ deadlineMs, signal })
  const instance = inventory.identity?.launchNonce ?? null
  const client = adapter.getProviderRelayClient()
  if (adapter.protocolVersion >= PROVIDER_RELAY_PROTOCOL_VERSION && !instance) {
    throw new Error('Relay-capable generation has no authenticated identity')
  }
  let recorded = inventory.liveRelays
  let outstanding = inventory.outstandingRelays ?? recorded
  if (
    inventory.outstandingRelays === undefined &&
    (inventory.liveRelays > 0 ||
      (inventory.identity?.providerRelay === true && !inventory.relayCountReported))
  ) {
    if (!client || !instance) {
      throw new Error('Relay inventory unavailable')
    }
    const listing = await listOrcadRelays(client, instance, deadlineMs, signal)
    recorded = listing.relays.length
    outstanding = countOutstandingOrcadRelays(listing)
    // A changed relay count can hide a PTY that started after the first read.
    if (
      (inventory.relayCountReported && recorded !== inventory.liveRelays) ||
      (inventory.liveRelays > 0 && outstanding === 0)
    ) {
      throw new Error('Relay work changed during split inventory')
    }
  }
  return [{ adapter, instance, sessions: inventory.sessions, recorded, outstanding }]
}

/** Read every installed generation and the relay-only clients for held newer generations. */
export async function listOrcadDaemonWork(
  provider: DaemonProvider,
  deadlineMs = Date.now() + ORCAD_DAEMON_CENSUS_BUDGET_MS,
  signal = AbortSignal.timeout(ORCAD_DAEMON_CENSUS_BUDGET_MS),
  report?: Report
) {
  const expired = (): boolean => signal.aborted || Date.now() >= deadlineMs
  if (expired()) {
    reportUnverifiable(report, BUDGET_REASON)
    return null
  }
  // The first failed read wins. Errors from an expired budget are reported as the budget instead.
  const failure: { reason?: string } = {}
  const fail = (reason: string): null => {
    reportUnverifiable(report, expired() ? BUDGET_REASON : reason)
    return null
  }
  const revision = providerRelaySpawnRevision()
  const held = heldNewerDaemonGenerations()
  const newer = newerDaemonRelayProbes(held)
  let leased = false
  let released = false
  const release = (): void => {
    if (!released) {
      released = true
      signal.removeEventListener('abort', release)
      for (const client of newer) {
        client.disconnect()
      }
    }
  }
  signal.addEventListener('abort', release, { once: true })
  try {
    const [installed, retained] = await Promise.all([
      listEveryDaemonGeneration(provider, (adapter) =>
        readInstalledGeneration(adapter, deadlineMs, signal).catch((error: unknown) => {
          failure.reason ??= `generation read failed: protocol ${adapter.protocolVersion}, ${errorMessage(error)}`
          throw error
        })
      ),
      Promise.all(
        newer.map(async (client) => {
          try {
            const instance = held.instances.get(client.protocolVersion)
            if (!instance) {
              throw new Error('Held relay daemon identity unavailable')
            }
            signal.throwIfAborted()
            await client.ensureConnectedWithin(remainingDaemonRequestTimeoutMs(deadlineMs)!)
            const listing = await listOrcadRelays(client, instance, deadlineMs, signal)
            // This client cannot retire the held generation. Keep even its finished records counted.
            return {
              client,
              instance,
              count: listing.relays.length
            }
          } catch (error) {
            failure.reason ??= HELD_REASON
            throw error
          }
        })
      )
    ])
    if (!installed) {
      return fail(failure.reason ?? PROVIDER_REASON)
    }
    if (newer.length !== held.protocols.length) {
      return fail(HELD_REASON)
    }
    const instances = new Map(installed.map(({ adapter, instance }) => [adapter, instance]))
    const covered = new Set([...instances.values(), ...retained.map(({ instance }) => instance)])
    const liveRelays =
      installed.reduce((sum, generation) => sum + generation.outstanding, 0) +
      retained.reduce((sum, generation) => sum + generation.count, 0)
    const terminalCount = installed.reduce((sum, generation) => sum + generation.sessions.length, 0)
    /** The first failed check, in the order the census has always applied them. */
    const ownedStartsFailure = (requireSameSpawns: boolean): string | null => {
      const currentHeld = heldNewerDaemonGenerations()
      const current = getAllDaemonAdapters(provider)
      if (requireSameSpawns) {
        const latestRevision = providerRelaySpawnRevision()
        if (revision === null || latestRevision === null) {
          return SPAWN_PENDING_REASON
        }
        if (revision !== latestRevision) {
          return SPAWNED_DURING_ZERO_REASON
        }
      }
      if (
        getDaemonProvider() !== provider ||
        currentHeld.protocols !== held.protocols ||
        currentHeld.instances !== held.instances ||
        currentHeld.runtimeDir !== held.runtimeDir ||
        current.length !== instances.size
      ) {
        return SET_CHANGED_REASON
      }
      for (const adapter of current) {
        const instance = instances.get(adapter)
        if (instance === undefined) {
          return SET_CHANGED_REASON
        }
        const latest = adapter.getDaemonIdentity() ?? adapter.getLastAuthenticatedDaemonIdentity()
        if (latest && latest.launchNonce !== instance) {
          return IDENTITY_CHANGED_REASON
        }
      }
      if (!providerRelayStartsCovered(covered)) {
        // Counts only: instance identities, relay ids and nonces stay out of the log.
        const uncovered = providerRelayUncoveredStarts(covered)
        return `uncovered ownership start: ${uncovered.starts} starts, ${uncovered.withoutIdentity} without identity, ${uncovered.relays} relays, ${uncovered.pendingSpawns} pending spawns, ${uncovered.startsWithUnansweredSpawn} starts with an unanswered spawn`
      }
      return null
    }
    const coversOwnedStarts = (requireSameSpawns = false): boolean =>
      ownedStartsFailure(requireSameSpawns) === null
    const currentFailure = (): string | null => {
      if (expired()) {
        return BUDGET_REASON
      }
      const owned = ownedStartsFailure(liveRelays + terminalCount === 0)
      if (owned) {
        return owned
      }
      if (
        installed.some(
          ({ adapter, instance }) => instance !== (adapter.getDaemonIdentity()?.launchNonce ?? null)
        )
      ) {
        return IDENTITY_CHANGED_REASON
      }
      if (!retained.every(({ client, instance }) => isSameRelayStart(client, instance))) {
        return HELD_IDENTITY_CHANGED_REASON
      }
      return null
    }
    const isCurrent = (onFailure?: Report): boolean => {
      const reason = currentFailure()
      if (reason !== null) {
        reportUnverifiable(onFailure, reason)
      }
      return reason === null
    }
    if (!isCurrent(report)) {
      return null
    }
    leased = true
    return {
      installed,
      retained,
      isCurrent,
      coversOwnedStarts,
      instances,
      liveRelays,
      terminalCount,
      release
    }
  } catch {
    return fail(failure.reason ?? 'census read failed')
  } finally {
    if (!leased) {
      release()
    }
  }
}

function unverifiableCensus(
  provider: DaemonProvider | null,
  inProcess: number | null
): OrcadTerminalCensus {
  return {
    ...UNVERIFIABLE,
    inProcessSessions: inProcess,
    ...(provider || heldNewerDaemonGenerations().protocols.length > 0 ? { liveRelays: null } : {})
  }
}

export async function collectOrcadTerminalCensus(
  activatedAt: number,
  /** A caller that stops drops its daemon inventory at once instead of holding it for the budget. */
  stopped?: AbortSignal
): Promise<OrcadTerminalCensus> {
  const provider = getDaemonProvider()
  const signal =
    stopped && AbortSignal.any([stopped, AbortSignal.timeout(ORCAD_DAEMON_CENSUS_BUDGET_MS)])
  // A host that is stopping already knows its census is gone, so that gap is not logged.
  const report: Report = (reason) => {
    if (!stopped?.aborted) {
      logUnverifiableCensus(reason)
    }
  }
  if (!provider) {
    report(NO_PROVIDER_REASON)
  }
  const [work, inProcess] = await Promise.all([
    provider ? listOrcadDaemonWork(provider, undefined, signal, report) : null,
    countInProcessTerminals().catch(() => null)
  ])
  try {
    stopped?.throwIfAborted()
    if (!work?.isCurrent(report)) {
      return unverifiableCensus(provider, inProcess)
    }
    if (inProcess === null) {
      report(IN_PROCESS_REASON)
      return unverifiableCensus(provider, inProcess)
    }
    lastUnverifiableReason = null
    return summarizeWork(work, inProcess, activatedAt)
  } finally {
    work?.release()
  }
}

function summarizeWork(
  work: NonNullable<Awaited<ReturnType<typeof listOrcadDaemonWork>>>,
  inProcess: number,
  activatedAt: number
): OrcadTerminalCensus {
  const { installed, retained, liveRelays, terminalCount } = work
  const protocols = new Set<number>()
  let startedSinceActivation: number | null = inProcess === 0 ? 0 : null
  for (const { adapter, sessions, outstanding } of installed) {
    if (sessions.length > 0 || outstanding > 0) {
      protocols.add(adapter.protocolVersion)
    }
    for (const { createdAt } of sessions) {
      if (!Number.isFinite(createdAt) || createdAt <= 0) {
        startedSinceActivation = null
      } else if (startedSinceActivation !== null && createdAt >= activatedAt) {
        startedSinceActivation++
      }
    }
  }
  for (const { client, count } of retained) {
    if (count > 0) {
      protocols.add(client.protocolVersion)
    }
  }
  const versions = [...protocols].sort((a, b) => a - b)
  return {
    liveSessions: terminalCount + liveRelays + inProcess,
    liveRelays,
    startedSinceActivation,
    daemonProtocolVersion: versions.length === 1 ? versions[0] : null,
    daemonProtocolVersions: versions,
    inProcessSessions: inProcess
  }
}
