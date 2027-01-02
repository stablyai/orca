import type {
  OrcadTerminalCensus,
  OrcadTerminalCensusFailure,
  OrcadTerminalCensusFailureStage
} from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { DaemonPtyAdapter } from '../../daemon/providers/adapter/daemon-pty-adapter'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { PROVIDER_RELAY_PROTOCOL_VERSION } from '../../daemon/protocol/daemon-provider-relay-protocol'
import {
  getAllDaemonAdapters,
  inventoriesCurrentDaemon,
  type DaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-routing'
import {
  countInProcessTerminals,
  getDaemonProvider,
  getRetainedRelayClients
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { DaemonPtyRouter } from '../../daemon/providers/routing/daemon-pty-router'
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

type CensusBudget = { deadlineMs: number; signal: AbortSignal }
type RelayGeneration = { client: DaemonClient; instance: string; outstanding: number }

class CensusStageError extends Error {
  constructor(
    readonly stage: OrcadTerminalCensusFailureStage,
    readonly protocolVersion: number | null
  ) {
    super(stage)
  }
}

const isExpired = ({ signal, deadlineMs }: CensusBudget): boolean =>
  signal.aborted || Date.now() >= deadlineMs

const fail = (
  stage: OrcadTerminalCensusFailureStage,
  protocolVersion: number | null = null
): OrcadTerminalCensusFailure => ({ stage, protocolVersion })

const stageError = (
  budget: CensusBudget,
  stage: OrcadTerminalCensusFailureStage,
  protocolVersion: number | null
): CensusStageError =>
  isExpired(budget)
    ? new CensusStageError('budget_exceeded', null)
    : new CensusStageError(stage, protocolVersion)

const toFailure = (
  reason: unknown,
  fallbackStage: OrcadTerminalCensusFailureStage,
  fallbackProtocol: number | null,
  budget: CensusBudget
): OrcadTerminalCensusFailure => {
  if (reason instanceof CensusStageError) {
    return fail(reason.stage, reason.protocolVersion)
  }
  return isExpired(budget) ? fail('budget_exceeded') : fail(fallbackStage, fallbackProtocol)
}

async function readInstalledGeneration(
  provider: DaemonProvider,
  adapter: DaemonPtyAdapter,
  budget: CensusBudget
) {
  let inventory: Awaited<ReturnType<DaemonPtyAdapter['listSessionsAndRelays']>>
  try {
    inventory = await adapter.listSessionsAndRelays(budget)
  } catch (error) {
    if (
      provider instanceof DaemonPtyRouter &&
      adapter !== provider.getCurrentAdapter() &&
      provider.retireExitedLegacyAdapter(adapter, error) !== 'not-exited'
    ) {
      return null
    }
    throw error
  }
  const instance = inventory.identity?.launchNonce ?? null
  const client = adapter.getProviderRelayClient()
  if (adapter.protocolVersion >= PROVIDER_RELAY_PROTOCOL_VERSION && !instance) {
    throw new CensusStageError('generation_identity_missing', adapter.protocolVersion)
  }
  let recorded = inventory.liveRelays
  let outstanding = inventory.outstandingRelays ?? recorded
  if (
    inventory.outstandingRelays === undefined &&
    (inventory.liveRelays > 0 ||
      (inventory.identity?.providerRelay === true && !inventory.relayCountReported))
  ) {
    if (!client || !instance) {
      throw new CensusStageError('relay_inventory_failed', adapter.protocolVersion)
    }
    let listing: Awaited<ReturnType<typeof listOrcadRelays>>
    try {
      listing = await listOrcadRelays(client, instance, budget.deadlineMs, budget.signal)
    } catch {
      throw stageError(budget, 'relay_inventory_failed', adapter.protocolVersion)
    }
    recorded = listing.relays.length
    outstanding = countOutstandingOrcadRelays(listing)
    // A changed relay count can hide a PTY that started after the first read.
    if (
      (inventory.relayCountReported && recorded !== inventory.liveRelays) ||
      (inventory.liveRelays > 0 && outstanding === 0)
    ) {
      throw new CensusStageError('relay_inventory_mismatch', adapter.protocolVersion)
    }
  }
  return { adapter, instance, sessions: inventory.sessions, recorded, outstanding }
}

async function readChatOnlyGeneration(
  client: DaemonClient,
  budget: CensusBudget
): Promise<RelayGeneration> {
  // Never reconnect chat-only clients: an empty retained daemon exits when its only client leaves.
  const instance = client.getDaemonIdentity()?.launchNonce ?? null
  if (!instance || !isSameRelayStart(client, instance)) {
    throw new CensusStageError('retained_relay_inventory_failed', client.protocolVersion)
  }
  const listing = await listOrcadRelays(client, instance, budget.deadlineMs, budget.signal)
  return { client, instance, outstanding: countOutstandingOrcadRelays(listing) }
}

async function readHeldNewerGeneration(
  client: DaemonClient,
  held: ReturnType<typeof heldNewerDaemonGenerations>,
  budget: CensusBudget
): Promise<RelayGeneration> {
  const instance = held.instances.get(client.protocolVersion)
  if (!instance) {
    throw new CensusStageError('held_newer_relay_failed', client.protocolVersion)
  }
  const timeoutMs = remainingDaemonRequestTimeoutMs(budget.deadlineMs)
  if (isExpired(budget) || timeoutMs === undefined) {
    throw new CensusStageError('budget_exceeded', null)
  }
  await client.ensureConnectedWithin(timeoutMs)
  const listing = await listOrcadRelays(client, instance, budget.deadlineMs, budget.signal)
  // This client cannot retire the held generation. Keep even its finished records counted.
  return { client, instance, outstanding: listing.relays.length }
}

async function settleGroup<Item extends { protocolVersion: number }, Value>(
  items: readonly Item[],
  read: (item: Item) => Promise<Value>,
  fallbackStage: OrcadTerminalCensusFailureStage,
  budget: CensusBudget
): Promise<{ ok: true; values: Value[] } | { ok: false; failure: OrcadTerminalCensusFailure }> {
  const results = await Promise.allSettled(items.map(read))
  const values: Value[] = []
  for (const [index, result] of results.entries()) {
    if (result.status === 'rejected') {
      const protocol = items[index]?.protocolVersion ?? null
      return { ok: false, failure: toFailure(result.reason, fallbackStage, protocol, budget) }
    }
    values.push(result.value)
  }
  return { ok: true, values }
}

function findOwnedStartFailure(args: {
  provider: DaemonProvider
  revision: number | null
  held: ReturnType<typeof heldNewerDaemonGenerations>
  instances: ReadonlyMap<DaemonPtyAdapter, string | null>
  chatOnly: readonly RelayGeneration[]
  covered: ReadonlySet<string | null>
  requireSameSpawns: boolean
}): OrcadTerminalCensusFailure | null {
  const { provider, revision, held, instances, chatOnly, covered, requireSameSpawns } = args
  const currentHeld = heldNewerDaemonGenerations()
  const current = getAllDaemonAdapters(provider)
  const currentChatOnly = getRetainedRelayClients()
  if (
    (requireSameSpawns && (revision === null || revision !== providerRelaySpawnRevision())) ||
    getDaemonProvider() !== provider ||
    currentHeld.protocols !== held.protocols ||
    currentHeld.instances !== held.instances ||
    currentHeld.runtimeDir !== held.runtimeDir ||
    current.length !== instances.size ||
    currentChatOnly.size !== chatOnly.length
  ) {
    return fail('census_snapshot_changed')
  }
  for (const adapter of current) {
    const instance = instances.get(adapter)
    const latest = adapter.getDaemonIdentity() ?? adapter.getLastAuthenticatedDaemonIdentity()
    if (instance === undefined || (latest && latest.launchNonce !== instance)) {
      return fail('census_snapshot_changed', adapter.protocolVersion)
    }
  }
  // Compare retained chat-only clients by Set membership/size + launchNonce (not Set identity).
  for (const { client, instance } of chatOnly) {
    if (!currentChatOnly.has(client) || !isSameRelayStart(client, instance)) {
      return fail('census_snapshot_changed', client.protocolVersion)
    }
  }
  return providerRelayStartsCovered(covered) ? null : fail('owned_relay_start_uncovered')
}

/** Read installed, chat-only retained, and held newer generations with failure attribution. */
async function inspectOrcadDaemonWork(
  provider: DaemonProvider,
  deadlineMs = Date.now() + ORCAD_DAEMON_CENSUS_BUDGET_MS,
  signal = AbortSignal.timeout(ORCAD_DAEMON_CENSUS_BUDGET_MS)
) {
  const budget: CensusBudget = { deadlineMs, signal }
  if (isExpired(budget)) {
    return { ok: false as const, failure: fail('budget_exceeded') }
  }
  if (!inventoriesCurrentDaemon(provider)) {
    return { ok: false as const, failure: fail('current_daemon_unavailable') }
  }
  if (provider instanceof DaemonPtyRouter) {
    provider.dropAlreadyRetiredLegacyAdapters()
  }
  const revision = providerRelaySpawnRevision()
  const held = heldNewerDaemonGenerations()
  const newer = newerDaemonRelayProbes(held)
  let leased = false
  let released = false
  // Disconnect only temporary newer probes; never disconnect app-owned chatOnly clients.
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
    if (
      held.protocols.length > 0 &&
      (held.runtimeDir === null || newer.length !== held.protocols.length)
    ) {
      return {
        ok: false as const,
        failure: fail('held_newer_relay_failed', held.protocols[0] ?? null)
      }
    }
    const [installedGroup, chatOnlyGroup, retainedGroup] = await Promise.all([
      settleGroup(
        [...getAllDaemonAdapters(provider)],
        (adapter) => readInstalledGeneration(provider, adapter, budget),
        'generation_inventory_failed',
        budget
      ),
      settleGroup(
        [...getRetainedRelayClients()],
        (client) => readChatOnlyGeneration(client, budget),
        'retained_relay_inventory_failed',
        budget
      ),
      settleGroup(
        newer,
        (client) => readHeldNewerGeneration(client, held, budget),
        'held_newer_relay_failed',
        budget
      )
    ])
    if (!installedGroup.ok) {
      return { ok: false as const, failure: installedGroup.failure }
    }
    if (!chatOnlyGroup.ok) {
      return { ok: false as const, failure: chatOnlyGroup.failure }
    }
    if (!retainedGroup.ok) {
      return { ok: false as const, failure: retainedGroup.failure }
    }
    const installed = installedGroup.values.filter(
      (entry): entry is NonNullable<typeof entry> => entry !== null
    )
    const chatOnly = chatOnlyGroup.values
    const retained = retainedGroup.values
    const relayOnly = [...chatOnly, ...retained]
    const instances = new Map(installed.map(({ adapter, instance }) => [adapter, instance]))
    const covered = new Set([...instances.values(), ...relayOnly.map(({ instance }) => instance)])
    const liveRelays =
      installed.reduce((sum, generation) => sum + generation.outstanding, 0) +
      relayOnly.reduce((sum, generation) => sum + generation.outstanding, 0)
    const terminalCount = installed.reduce((sum, generation) => sum + generation.sessions.length, 0)
    const owned = { provider, revision, held, instances, chatOnly, covered }
    const coversOwnedStarts = (requireSameSpawns = false): boolean =>
      findOwnedStartFailure({ ...owned, requireSameSpawns }) === null
    const currentFailure = (): OrcadTerminalCensusFailure | null => {
      if (isExpired(budget)) {
        return fail('budget_exceeded')
      }
      const ownedFailure = findOwnedStartFailure({
        ...owned,
        requireSameSpawns: liveRelays + terminalCount === 0
      })
      if (ownedFailure) {
        return ownedFailure
      }
      const staleInstalled = installed.find(
        ({ adapter, instance }) => instance !== (adapter.getDaemonIdentity()?.launchNonce ?? null)
      )
      if (staleInstalled) {
        return fail('census_snapshot_changed', staleInstalled.adapter.protocolVersion)
      }
      const staleRelay = relayOnly.find(
        ({ client, instance }) => !isSameRelayStart(client, instance)
      )
      return staleRelay ? fail('census_snapshot_changed', staleRelay.client.protocolVersion) : null
    }
    const isCurrent = (): boolean => currentFailure() === null
    const failure = currentFailure()
    if (failure) {
      return { ok: false as const, failure }
    }
    leased = true
    return {
      ok: true as const,
      work: {
        installed,
        chatOnly,
        retained,
        isCurrent,
        currentFailure,
        coversOwnedStarts,
        instances,
        liveRelays,
        terminalCount,
        release
      }
    }
  } catch (error) {
    return {
      ok: false as const,
      failure: toFailure(error, 'generation_inventory_failed', null, budget)
    }
  } finally {
    if (!leased) {
      release()
    }
  }
}

type OrcadDaemonWork = Extract<
  Awaited<ReturnType<typeof inspectOrcadDaemonWork>>,
  { ok: true }
>['work']

/** Read every installed generation, chat-only retained relay client, and held newer generation. */
export async function listOrcadDaemonWork(
  provider: DaemonProvider,
  deadlineMs = Date.now() + ORCAD_DAEMON_CENSUS_BUDGET_MS,
  signal = AbortSignal.timeout(ORCAD_DAEMON_CENSUS_BUDGET_MS)
): Promise<OrcadDaemonWork | null> {
  const inspection = await inspectOrcadDaemonWork(provider, deadlineMs, signal)
  return inspection.ok ? inspection.work : null
}

export async function collectOrcadTerminalCensus(
  activatedAt: number,
  /** A caller that stops drops its daemon inventory at once instead of holding it for the budget. */
  stopped?: AbortSignal
): Promise<OrcadTerminalCensus> {
  const provider = getDaemonProvider()
  const signal =
    stopped && AbortSignal.any([stopped, AbortSignal.timeout(ORCAD_DAEMON_CENSUS_BUDGET_MS)])
  const [inspection, inProcess] = await Promise.all([
    provider
      ? inspectOrcadDaemonWork(provider, undefined, signal)
      : Promise.resolve({ ok: false as const, failure: fail('no_daemon_provider') }),
    countInProcessTerminals().catch(() => null)
  ])
  const work = inspection.ok ? inspection.work : null
  try {
    stopped?.throwIfAborted()
    const failure = inspection.ok ? inspection.work.currentFailure() : inspection.failure
    if (!work || failure || inProcess === null) {
      return {
        ...UNVERIFIABLE,
        inProcessSessions: inProcess,
        ...(provider || heldNewerDaemonGenerations().protocols.length > 0
          ? { liveRelays: null }
          : {}),
        unverifiableCause: failure ?? fail('in_process_count_failed')
      }
    }
    return summarizeWork(work, inProcess, activatedAt)
  } finally {
    work?.release()
  }
}

function summarizeWork(
  work: OrcadDaemonWork,
  inProcess: number,
  activatedAt: number
): OrcadTerminalCensus {
  const { installed, chatOnly, retained, liveRelays, terminalCount } = work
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
  for (const { client, outstanding } of [...chatOnly, ...retained]) {
    if (outstanding > 0) {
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
