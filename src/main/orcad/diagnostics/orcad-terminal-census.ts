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
import { newerDaemonRelayClients } from '../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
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
  const generation = {
    adapter,
    instance,
    sessions: inventory.sessions,
    recorded: inventory.liveRelays,
    outstanding: inventory.outstandingRelays ?? inventory.liveRelays,
    listing: undefined as ProviderRelayListResult | undefined
  }
  if (
    inventory.outstandingRelays === undefined &&
    (inventory.liveRelays > 0 ||
      (inventory.identity?.providerRelay === true && !inventory.relayCountReported))
  ) {
    if (!client || !instance) {
      throw new Error('Relay inventory unavailable')
    }
    generation.listing = await listOrcadRelays(client, instance, signal)
    generation.outstanding = countOutstandingOrcadRelays(generation.listing)
    generation.recorded = generation.listing.relays.length
  }
  return [generation]
}

/** Read every installed generation and the relay-only clients for held newer generations. */
export async function listOrcadDaemonWork(
  provider: DaemonProvider,
  deadlineMs = Date.now() + ORCAD_DAEMON_CENSUS_BUDGET_MS,
  signal = AbortSignal.timeout(ORCAD_DAEMON_CENSUS_BUDGET_MS)
) {
  const held = heldNewerDaemonGenerations()
  const newer = newerDaemonRelayClients()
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
    const isCurrent = (): boolean => {
      const current = getAllDaemonAdapters(provider)
      const currentHeld = heldNewerDaemonGenerations()
      return (
        !signal.aborted &&
        getDaemonProvider() === provider &&
        current.length === instances.size &&
        current.every(
          (adapter) =>
            instances.has(adapter) &&
            instances.get(adapter) === (adapter.getDaemonIdentity()?.launchNonce ?? null)
        ) &&
        currentHeld.protocols === held.protocols &&
        currentHeld.instances === held.instances &&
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
    return { installed, retained, isCurrent, instances, liveRelays, terminalCount }
  } catch {
    return null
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
  if (!work?.isCurrent() || inProcess === null) {
    return {
      ...UNVERIFIABLE,
      inProcessSessions: inProcess,
      ...(provider || heldNewerDaemonGenerations().protocols.length > 0 ? { liveRelays: null } : {})
    }
  }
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
