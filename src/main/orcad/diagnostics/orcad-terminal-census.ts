import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { DaemonPtyAdapter } from '../../daemon/providers/adapter/daemon-pty-adapter'
import { PROVIDER_RELAY_PROTOCOL_VERSION } from '../../daemon/protocol/daemon-provider-relay-protocol'
import {
  getAllDaemonAdapters,
  listEveryDaemonGeneration,
  type DaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-routing'
import {
  countInProcessTerminals,
  getDaemonProvider,
  readDaemonProviderLifecycle
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { heldNewerDaemonGenerations } from '../../daemon/providers/routing/daemon-newer-protocol-hold'
import { newerDaemonRelayProbes } from '../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import {
  providerRelaySpawnRevision,
  providerRelayStartsCovered
} from '../../provider-relay/provider-relay-ownership'
import { remainingDaemonRequestTimeoutMs } from '../../daemon/launch/daemon-request-deadline'
import {
  countOutstandingOrcadRelays,
  isSameRelayStart,
  listOrcadRelays
} from '../daemon/orcad-finished-relays'

export const ORCAD_DAEMON_CENSUS_BUDGET_MS = 5_000

const UNVERIFIABLE: OrcadTerminalCensus = {
  liveSessions: null,
  startedSinceActivation: null,
  daemonProtocolVersion: null,
  inProcessSessions: null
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
  signal = AbortSignal.timeout(Math.max(1, deadlineMs - Date.now()))
) {
  if (signal.aborted || Date.now() >= deadlineMs) {
    return null
  }
  let lifecycle
  try {
    lifecycle = await readDaemonProviderLifecycle({ deadlineMs, signal })
  } catch {
    return null
  }
  if (
    signal.aborted ||
    Date.now() >= deadlineMs ||
    lifecycle.kind === 'never-installed' ||
    lifecycle.kind === 'uncertainty' ||
    lifecycle.provider !== provider
  ) {
    return null
  }
  if (lifecycle.kind === 'exited') {
    if (!lifecycle.isCurrent()) {
      return null
    }
    return {
      kind: 'absent' as const,
      isCurrent: lifecycle.isCurrent,
      release: () => {}
    }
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
        readInstalledGeneration(adapter, deadlineMs, signal)
      ),
      Promise.all(
        newer.map(async (client) => {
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
        })
      )
    ])
    if (!installed || newer.length !== held.protocols.length) {
      return null
    }
    const instances = new Map(installed.map(({ adapter, instance }) => [adapter, instance]))
    const covered = new Set([...instances.values(), ...retained.map(({ instance }) => instance)])
    const liveRelays =
      installed.reduce((sum, generation) => sum + generation.outstanding, 0) +
      retained.reduce((sum, generation) => sum + generation.count, 0)
    const terminalCount = installed.reduce((sum, generation) => sum + generation.sessions.length, 0)
    const coversOwnedStarts = (requireSameSpawns = false): boolean => {
      const currentHeld = heldNewerDaemonGenerations()
      const current = getAllDaemonAdapters(provider)
      return (
        lifecycle.isCurrent() &&
        (!requireSameSpawns || (revision !== null && revision === providerRelaySpawnRevision())) &&
        getDaemonProvider() === provider &&
        currentHeld.protocols === held.protocols &&
        currentHeld.instances === held.instances &&
        currentHeld.runtimeDir === held.runtimeDir &&
        current.length === instances.size &&
        current.every((adapter) => {
          const instance = instances.get(adapter)
          const latest = adapter.getDaemonIdentity() ?? adapter.getLastAuthenticatedDaemonIdentity()
          return instance !== undefined && (!latest || latest.launchNonce === instance)
        }) &&
        providerRelayStartsCovered(covered)
      )
    }
    const isCurrent = (): boolean =>
      !signal.aborted &&
      Date.now() < deadlineMs &&
      coversOwnedStarts(liveRelays + terminalCount === 0) &&
      installed.every(
        ({ adapter, instance }) => instance === (adapter.getDaemonIdentity()?.launchNonce ?? null)
      ) &&
      retained.every(({ client, instance }) => isSameRelayStart(client, instance))
    if (!isCurrent()) {
      return null
    }
    leased = true
    return {
      kind: 'counted' as const,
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
    return null
  } finally {
    if (!leased) {
      release()
    }
  }
}

export async function collectOrcadTerminalCensus(
  activatedAt: number,
  /** A caller that stops drops its daemon inventory at once instead of holding it for the budget. */
  stopped?: AbortSignal
): Promise<OrcadTerminalCensus> {
  const provider = getDaemonProvider()
  const deadlineMs = Date.now() + ORCAD_DAEMON_CENSUS_BUDGET_MS
  const signal =
    stopped && AbortSignal.any([stopped, AbortSignal.timeout(ORCAD_DAEMON_CENSUS_BUDGET_MS)])
  const [work, inProcess] = await Promise.all([
    provider ? listOrcadDaemonWork(provider, deadlineMs, signal) : null,
    countInProcessTerminals().catch(() => null)
  ])
  try {
    stopped?.throwIfAborted()
    if (work?.kind === 'counted' && work.isCurrent() && inProcess !== null) {
      return summarizeWork(work, inProcess, activatedAt)
    }
    const absent = work?.kind === 'absent' && work.isCurrent()
    return {
      ...UNVERIFIABLE,
      inProcessSessions: inProcess,
      ...((!absent && (provider || getDaemonProvider())) ||
      heldNewerDaemonGenerations().protocols.length
        ? { liveRelays: null }
        : {})
    }
  } finally {
    work?.release()
  }
}

function summarizeWork(
  work: Extract<NonNullable<Awaited<ReturnType<typeof listOrcadDaemonWork>>>, { kind: 'counted' }>,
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
