// Which paired servers list bots here, kept in step with the server catalog and each server's connection.
import {
  runtimeStatusSubscriptionsFor,
  subscribeStoreWithStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import type { BotChangeScope } from '../../../shared/bots/bot-change-scope'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  isLoadableRelayedWslHost,
  readAnsweredRelayedWslMachines,
  readRelayedWslHosts,
  subscribeRelayedWslHosts
} from '../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { parseRelayedWslHostEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RelayedWslHostView } from '../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { lastVerifiedRuntimeStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import type { AppState } from '@/store/types'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  readBotHostState,
  readLiveBotHostIds,
  readUpdateNeededBotHosts,
  setBotHostListing,
  type BotHostListing,
  type BotHostState
} from './bot-catalog-snapshot'
import {
  markKeptBotHostDirty,
  readKeptBotHostIds,
  readKeptBotHostList,
  retainKeptBotHostLists,
  setKeptBotHomesReader
} from './bot-host-kept-lists'
import { keptBotHomes } from './bot-host-kept-homes'
import { retainListedBotGroupHosts } from './bot-group-catalog-snapshot'
import { emitBotsChangedWindowEvent } from './bots-changed-window-event'
import { advanceBotHostGeneration, noteBotHostCameBack } from './bot-host-link-read'
import type { SharedBotHostView } from '../../../shared/bots/shared-bot-hosts'
import { sharedBotPlaceholder } from './shared-bot-placeholder'
import {
  readSharedBotHosts,
  sharedBotHostsHydrated,
  subscribeSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

type BotHostListingStoreState = Pick<
  AppState,
  'runtimeEnvironments' | 'runtimeEnvironmentCatalogHydrated' | 'folderWorkspaces'
>

export type BotHostListingInput = BotHostListingStoreState & {
  runtimeStatusByEnvironmentId: RuntimeStatuses
  /** Agents other people shared with this account: listed live while their relay link is. */
  sharedBotHosts?: readonly SharedBotHostView[]
  /** Whether `sharedBotHosts` is main's answer yet; before it, no shared agent's kept list is dropped. */
  sharedBotHostsHydrated?: boolean
  /** Paired machines' own WSL hosts, reached through those machines (relayed-wsl-hosts.ts). */
  relayedWslHosts?: readonly RelayedWslHostView[]
  /** Paired machines that have answered a WSL host list this session; omitted hosts on them are gone. */
  answeredRelayedMachines?: ReadonlySet<string>
}

type HostRead = {
  state: (hostId: ExecutionHostId) => BotHostState | null
  updateNeeded: readonly ExecutionHostId[]
  keptHostIds?: readonly ExecutionHostId[]
}

/**
 * Each paired server that serves bots is listed while connected, and stays listed from its last
 * read while disconnected, kept across restarts. An older server is not listed; it asks for an update instead. A server
 * whose status isn't known yet keeps what it had. In a paired web window this app's own runtime is
 * the server, so only the server is listed.
 */
export function computeBotHostListing(
  input: BotHostListingInput,
  previous: HostRead,
  { webClient }: { webClient: boolean }
): BotHostListing {
  const hosts: BotHostListing['hosts'][number][] = webClient
    ? []
    : [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }]
  const updateNeeded: ExecutionHostId[] = []
  // Test stores and early startup may not have the server catalog yet.
  for (const environment of input.runtimeEnvironments ?? []) {
    const hostId = toRuntimeExecutionHostId(environment.id)
    const entry = input.runtimeStatusByEnvironmentId?.get(environment.id)
    const connection = runtimeHostConnectionStateForEntry(entry)
    const connected = connection === 'connected' || connection === 'workspace-window-closed'
    const status = connected ? lastVerifiedRuntimeStatus(entry) : null
    if (status?.capabilities?.includes(BOTS_MOBILE_RUNTIME_CAPABILITY)) {
      hosts.push({ hostId, state: 'live' })
    } else if (status) {
      updateNeeded.push(hostId)
    } else if (previous.state(hostId) !== null) {
      hosts.push({ hostId, state: connected ? 'live' : 'offline' })
    } else if (previous.updateNeeded.includes(hostId)) {
      updateNeeded.push(hostId)
    }
  }
  const pairedMachineIds = new Set((input.runtimeEnvironments ?? []).map((env) => env.id))
  const listedRelayed = new Set<ExecutionHostId>()
  for (const host of input.relayedWslHosts ?? []) {
    if (
      input.runtimeEnvironmentCatalogHydrated &&
      !pairedMachineIds.has(host.pairedEnvironmentId)
    ) {
      continue
    }
    listedRelayed.add(toRuntimeExecutionHostId(host.environmentId))
    listRelayedWslBotHost(input, host, previous, hosts, updateNeeded)
  }
  for (const hostId of previous.keptHostIds ?? []) {
    if (listedRelayed.has(hostId)) {
      continue
    }
    const parsed = parseExecutionHostId(hostId)
    const target =
      parsed?.kind === 'runtime' ? parseRelayedWslHostEnvironmentId(parsed.environmentId) : null
    if (
      target &&
      (!input.runtimeEnvironmentCatalogHydrated ||
        pairedMachineIds.has(target.pairedEnvironmentId)) &&
      !input.answeredRelayedMachines?.has(target.pairedEnvironmentId) &&
      previous.state(hostId) !== null
    ) {
      hosts.push({ hostId, state: 'offline' })
    }
  }
  const sharedBotHosts = input.sharedBotHosts ?? []
  for (const shared of sharedBotHosts) {
    hosts.push({
      hostId: toRuntimeExecutionHostId(shared.environmentId),
      state: shared.link === 'live' ? 'live' : shared.accepting ? 'connecting' : 'offline',
      placeholder: sharedBotPlaceholder(shared)
    })
  }
  return { hosts, updateNeeded }
}

/**
 * A paired machine's own WSL host lists its bots as a paired server does, through its machine: live
 * while the machine relays to it and its own status serves bots. A stopped host is never read; it
 * stays listed from its last read, dimmed, and only its machine starts it.
 */
function listRelayedWslBotHost(
  input: BotHostListingInput,
  host: RelayedWslHostView,
  previous: HostRead,
  hosts: BotHostListing['hosts'][number][],
  updateNeeded: ExecutionHostId[]
): void {
  const hostId = toRuntimeExecutionHostId(host.environmentId)
  if (host.needsUpdate || host.relay === 'update-needed') {
    updateNeeded.push(hostId)
    return
  }
  const machine = runtimeHostConnectionStateForEntry(
    input.runtimeStatusByEnvironmentId?.get(host.pairedEnvironmentId)
  )
  const reachable =
    isLoadableRelayedWslHost(host) &&
    (machine === 'connected' || machine === 'workspace-window-closed')
  const status = reachable
    ? lastVerifiedRuntimeStatus(input.runtimeStatusByEnvironmentId?.get(host.environmentId))
    : null
  if (status?.capabilities?.includes(BOTS_MOBILE_RUNTIME_CAPABILITY)) {
    hosts.push({ hostId, state: 'live' })
  } else if (status) {
    updateNeeded.push(hostId)
  } else if (previous.state(hostId) !== null) {
    // Its status comes with its machine's next list; until then it is read from what was kept.
    hosts.push({ hostId, state: 'offline' })
  }
}

/** A relayed WSL host's kept bots stay while its machine is paired here and has not dropped it. */
function relayedWslHostPairing(
  hostId: ExecutionHostId,
  machines: ReadonlyMap<string, string>,
  listedRelayed: ReadonlySet<ExecutionHostId>,
  answeredMachines?: ReadonlySet<string>
): string | undefined {
  const host = parseExecutionHostId(hostId)
  const target =
    host?.kind === 'runtime' ? parseRelayedWslHostEnvironmentId(host.environmentId) : null
  if (!target) {
    return undefined
  }
  if (answeredMachines?.has(target.pairedEnvironmentId) && !listedRelayed.has(hostId)) {
    return undefined
  }
  const machine = machines.get(target.pairedEnvironmentId)
  return machine === undefined ? undefined : `relayed|${machine}`
}

/**
 * Keeps the bot hosts in step with the app store. A server that comes back, or is newly listed,
 * re-reads through its own bots-changed event, so every bot view reads that one server again.
 */
export function syncBotHostListing(input: BotHostListingInput, webClient: boolean): void {
  let keptHostIds: readonly ExecutionHostId[]
  if (input.runtimeEnvironmentCatalogHydrated && (input.sharedBotHostsHydrated ?? true)) {
    const machines = new Map(
      (input.runtimeEnvironments ?? []).map((env): [string, string] => [
        env.id,
        // The server's key and its pairing: a re-pair to another server under the same id changes it.
        `${env.hostKeyFingerprint ?? ''}|${env.pairingRevision ?? ''}`
      ])
    )
    const paired = new Map([
      ...[...machines].map(([id, pairing]): [ExecutionHostId, string] => [
        toRuntimeExecutionHostId(id),
        pairing
      ]),
      ...(input.sharedBotHosts ?? []).map((shared): [ExecutionHostId, string] => [
        toRuntimeExecutionHostId(shared.environmentId),
        `share|${shared.shareId}`
      ])
    ])
    const listedRelayed = new Set(
      (input.relayedWslHosts ?? []).map((host) => toRuntimeExecutionHostId(host.environmentId))
    )
    keptHostIds = retainKeptBotHostLists(
      (hostId) =>
        paired.get(hostId) ??
        relayedWslHostPairing(hostId, machines, listedRelayed, input.answeredRelayedMachines)
    )
  } else {
    keptHostIds = readKeptBotHostIds()
  }
  const listing = computeBotHostListing(
    input,
    {
      // A server not listed yet this session, but read before, is listed from that read.
      state: (hostId) =>
        readBotHostState(hostId) ?? (readKeptBotHostList(hostId) ? 'offline' : null),
      updateNeeded: readUpdateNeededBotHosts(),
      keptHostIds
    },
    { webClient }
  )
  // It may have changed while away: no view acts on a read from before, or one still out from then.
  // Counted before the listing shows it live, so a read sent as it publishes is one of this return.
  const becameLive = setBotHostListing(listing, (hosts) => hosts.forEach(advanceBotHostGeneration))
  retainListedBotGroupHosts()
  for (const hostId of becameLive) {
    noteBotHostCameBack(hostId, true)
    emitBotsChangedWindowEvent(hostId)
  }
}

/** A paired server's bots changed: every bot view re-reads that server, if listed. */
export function emitPairedBotsChanged(environmentId: string, scope?: BotChangeScope): void {
  const hostId = toRuntimeExecutionHostId(environmentId)
  if (readBotHostState(hostId) === 'live') {
    emitBotsChangedWindowEvent(hostId, scope)
  }
}

/**
 * A paired server's event stream came back after changes were lost, though the server stayed listed:
 * as when it comes back from offline, nothing acts on a read from before, or one still out from then,
 * and every bot view re-reads it.
 */
export function emitPairedBotsStreamCameBack(environmentId: string): void {
  const hostId = toRuntimeExecutionHostId(environmentId)
  if (readBotHostState(hostId) === 'live') {
    noteBotHostCameBack(hostId)
    emitBotsChangedWindowEvent(hostId)
  }
}

/** Starts following the store; local-only windows never pass the reference gate, so they do no work. */
type BotHostListingStore = Omit<BotHostListingInput, 'sharedBotHosts' | 'sharedBotHostsHydrated'>

export function installBotHostListing(
  store: {
    getState: () => BotHostListingStore
    subscribe: (
      listener: (state: BotHostListingStore, previous: BotHostListingStore) => void
    ) => () => void
  },
  webClient: boolean
): () => void {
  const sync = (state: BotHostListingStoreState, statuses: RuntimeStatuses): void =>
    syncBotHostListing(
      {
        ...pickListingState(state),
        runtimeStatusByEnvironmentId: statuses,
        sharedBotHosts: readSharedBotHosts(),
        sharedBotHostsHydrated: sharedBotHostsHydrated(),
        relayedWslHosts: readRelayedWslHosts(),
        answeredRelayedMachines: readAnsweredRelayedWslMachines()
      },
      webClient
    )
  const statusReads = runtimeStatusSubscriptionsFor(store)
  sync(store.getState(), statusReads.readStatuses())
  // Homes are read once per flush; a catalog change only marks the connected servers dirty.
  setKeptBotHomesReader((hostId, list) =>
    keptBotHomes(hostId, list, selectFolderWorkspaces(store.getState()) ?? [])
  )
  const stopShared = subscribeSharedBotHosts(() =>
    sync(store.getState(), statusReads.readStatuses())
  )
  const stopRelayed = subscribeRelayedWslHosts(() =>
    sync(store.getState(), statusReads.readStatuses())
  )
  const stopStore = subscribeStoreWithStatuses(
    store,
    (state, previous, statuses, previousStatuses) => {
      if (selectFolderWorkspaces(state) !== selectFolderWorkspaces(previous)) {
        readLiveBotHostIds().forEach(markKeptBotHostDirty)
      }
      if (
        state.runtimeEnvironments === previous.runtimeEnvironments &&
        statuses === previousStatuses &&
        state.runtimeEnvironmentCatalogHydrated === previous.runtimeEnvironmentCatalogHydrated
      ) {
        return
      }
      sync(state, statuses)
    }
  )
  return () => {
    stopShared()
    stopRelayed()
    stopStore()
  }
}

function pickListingState(state: BotHostListingStoreState): BotHostListingStoreState {
  return {
    runtimeEnvironments: state.runtimeEnvironments,
    runtimeEnvironmentCatalogHydrated: state.runtimeEnvironmentCatalogHydrated,
    folderWorkspaces: selectFolderWorkspaces(state)
  }
}
