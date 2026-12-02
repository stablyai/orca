import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { DaemonPtyAdapter } from '../../daemon/providers/adapter/daemon-pty-adapter'
import type { ProviderRelayListResult } from '../../daemon/protocol/daemon-provider-relay-protocol'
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
import { providerRelayStartsCovered } from '../../provider-relay/provider-relay-ownership'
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
  let listing: ProviderRelayListResult | undefined
  if (
    inventory.outstandingRelays === undefined &&
    (inventory.liveRelays > 0 ||
      (inventory.identity?.providerRelay === true && !inventory.relayCountReported))
  ) {
    if (!client || !instance) {
      throw new Error('Relay inventory unavailable')
    }
    listing = await listOrcadRelays(client, instance, signal)
  }
  const outstanding = listing
    ? countOutstandingOrcadRelays(listing)
    : (inventory.outstandingRelays ?? inventory.liveRelays)
  // A relay can disappear after the PTY snapshot while a new PTY starts in its place.
  if (listing && inventory.liveRelays > 0 && outstanding === 0) {
    throw new Error('Relay work changed during split inventory')
  }
  return [
    {
      adapter,
      instance,
      sessions: inventory.sessions,
      recorded: listing?.relays.length ?? inventory.liveRelays,
      outstanding,
      listing
    }
  ]
}

/** Read every installed generation and the relay-only clients for held newer generations. */
export async function listOrcadDaemonWork(
  provider: DaemonProvider,
  deadlineMs = Date.now() + ORCAD_DAEMON_CENSUS_BUDGET_MS,
  signal = AbortSignal.timeout(ORCAD_DAEMON_CENSUS_BUDGET_MS)
) {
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
    signal.throwIfAborted()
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
          const listing = await listOrcadRelays(client, instance, signal)
          // This client cannot retire the held generation. Keep even its finished records counted.
          return {
            client,
            instance,
            protocolVersion: client.protocolVersion,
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
    const coversOwnedStarts = (): boolean => {
      const currentHeld = heldNewerDaemonGenerations()
      const current = getAllDaemonAdapters(provider)
      return (
        getDaemonProvider() === provider &&
        currentHeld.protocols === held.protocols &&
        currentHeld.instances === held.instances &&
        currentHeld.runtimeDir === held.runtimeDir &&
        current.length === instances.size &&
        current.every((adapter) => {
          const latest = adapter.getDaemonIdentity() ?? adapter.getLastAuthenticatedDaemonIdentity()
          return (
            instances.has(adapter) && (!latest || latest.launchNonce === instances.get(adapter))
          )
        }) &&
        providerRelayStartsCovered(covered)
      )
    }
    const isCurrent = (): boolean => {
      const current = getAllDaemonAdapters(provider)
      return (
        !signal.aborted &&
        coversOwnedStarts() &&
        current.length === instances.size &&
        current.every(
          (adapter) =>
            instances.has(adapter) &&
            instances.get(adapter) === (adapter.getDaemonIdentity()?.launchNonce ?? null)
        ) &&
        retained.every(({ client, instance }) => isSameRelayStart(client, instance))
      )
    }
    if (!isCurrent()) {
      return null
    }
    const liveRelays =
      installed.reduce((sum, generation) => sum + generation.outstanding, 0) +
      retained.reduce((sum, generation) => sum + generation.count, 0)
    const terminalCount = installed.reduce((sum, generation) => sum + generation.sessions.length, 0)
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
    return null
  } finally {
    if (!leased) {
      release()
    }
  }
}

export async function collectOrcadTerminalCensus(
  activatedAt: number
): Promise<OrcadTerminalCensus> {
  const provider = getDaemonProvider()
  const [work, inProcess] = await Promise.all([
    provider ? listOrcadDaemonWork(provider) : null,
    countInProcessTerminals().catch(() => null)
  ])
  try {
    if (!work?.isCurrent() || inProcess === null) {
      return {
        ...UNVERIFIABLE,
        inProcessSessions: inProcess,
        ...(provider || heldNewerDaemonGenerations().protocols.length > 0
          ? { liveRelays: null }
          : {})
      }
    }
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
  for (const { protocolVersion, count } of retained) {
    if (count > 0) {
      protocols.add(protocolVersion)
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
