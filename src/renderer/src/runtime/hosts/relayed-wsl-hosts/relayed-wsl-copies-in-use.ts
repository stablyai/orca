import { useMemo, useSyncExternalStore } from 'react'
import { ownWorkspaceKeys } from '@/lib/workspace/ownership/own-workspace-entries'
import { subscribeWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { getWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { useAppStore } from '@/store'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { collectWorkspaceSurfaceOwners } from '@/store/slices/worktrees/teardown/host-twin-purge-scopes'
import type { AppState } from '@/store/types'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { relayedWslDirectCopies } from '../../../../../shared/remote-runtime/relay/relayed-wsl-direct-copies'
import {
  withoutRelayedWslCopies,
  type RelayedWslCopies
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-listed-copies'
import {
  relayedWslHostsSnapshot,
  subscribeRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { WindowOwnershipLookup } from '../../../../../shared/window-ownership/window-ownership-lookup'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'

/** Everything identitiesInUse reads; only worktreesByRepo is read conditionally. */
const SEAM_IN_USE_FIELDS = [
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'unifiedTabsByWorktree',
  'tabsByWorktree',
  'ptyIdsByTabId',
  'terminalLayoutsByTabId',
  'lastKnownRelayPtyIdByTabId',
  'deferredSshSessionIdsByTabId',
  'pendingReconnectPtyIdByTabId',
  'browserTabsByWorktree',
  'browserPagesByWorkspace',
  'remoteBrowserPageHandlesByPageId',
  'openFiles',
  'restoredRuntimeHostIdByWorkspaceSessionKey'
] as const

type DirectHosts = RelayedWslCopies['directHostByRelayedHost']

const NO_DIRECT_HOSTS: DirectHosts = new Map()
let directHosts: { inputs: readonly unknown[]; hosts: DirectHosts } = {
  inputs: [],
  hosts: NO_DIRECT_HOSTS
}
let latest: { inputs: readonly unknown[]; copies: RelayedWslCopies } | null = null

const sameInputs = (left: readonly unknown[], right: readonly unknown[]): boolean =>
  left.length === right.length && left.every((input, index) => input === right[index])

function selectDirectHostByRelayedHost(state: AppState, statuses: RuntimeStatuses): DirectHosts {
  const views = relayedWslHostsSnapshot()
  if (views.size === 0) {
    return NO_DIRECT_HOSTS
  }
  const inputs = [views, state.runtimeEnvironments, statuses]
  if (!sameInputs(directHosts.inputs, inputs)) {
    const next = new Map(
      [
        ...relayedWslDirectCopies([...views.values()], state.runtimeEnvironments ?? [], statuses)
      ].map(([relayed, direct]) => [
        toRuntimeExecutionHostId(relayed),
        toRuntimeExecutionHostId(direct)
      ])
    )
    const { hosts } = directHosts
    const unchanged =
      next.size === hosts.size && [...next].every(([id, to]) => hosts.get(id) === to)
    directHosts = { inputs, hosts: unchanged ? hosts : next }
  }
  return directHosts.hosts
}

/** Workspaces only the relayed row reaches: the active one, any with a tab, terminal or file open
 *  through the relay, and those another window holds. */
function identitiesInUse(
  state: AppState,
  ownership: WindowOwnershipLookup,
  relayedHosts: DirectHosts
): ReadonlySet<string> {
  const inUse = new Set<string>()
  const add = (hostId: ExecutionHostId | null | undefined, workspaceId: string): void => {
    if (hostId && relayedHosts.has(hostId)) {
      inUse.add(composeWorktreeHostIdentity(hostId, workspaceId))
    }
  }
  if (state.activeWorktreeId) {
    add(state.activeWorkspaceExecutionHostId, state.activeWorktreeId)
  }
  const openIds = new Set([
    ...ownWorkspaceKeys(state.unifiedTabsByWorktree),
    ...ownWorkspaceKeys(state.tabsByWorktree),
    ...ownWorkspaceKeys(state.browserTabsByWorktree),
    ...state.openFiles.map((file) => file.worktreeId)
  ])
  for (const workspaceId of openIds) {
    const hasTabs =
      state.unifiedTabsByWorktree[workspaceId]?.length || state.tabsByWorktree[workspaceId]?.length
    const owners = collectWorkspaceSurfaceOwners(state, workspaceId)
    if (owners.length === 0 && hasTabs) {
      const restored = state.restoredRuntimeHostIdByWorkspaceSessionKey?.[workspaceId]
      add(parseExecutionHostId(restored)?.id, workspaceId)
    }
    for (const hostId of owners) {
      add(hostId, workspaceId)
    }
  }
  for (const identity of Object.keys(ownership.snapshot.ownerByWorkspace)) {
    const hostId = getExecutionHostIdFromWorktreeHostIdentity(identity)
    if (hostId && relayedHosts.has(hostId)) {
      inUse.add(identity)
    }
  }
  const worktreesByRepo = selectWorktreesByRepo(state)
  for (const { claims } of ownership.snapshot.claims) {
    for (const claim of claims) {
      if (claim.kind === 'project' && relayedHosts.has(claim.hostId)) {
        for (const worktree of worktreesByRepo[claim.repoId] ?? []) {
          add(worktree.hostId, worktree.id)
        }
      }
    }
  }
  return inUse
}

/** What lists need to show a server reached both directly and through its machine once; undefined
 *  while no relayed WSL host has a live direct copy. */
export function readRelayedWslCopies(
  state: AppState,
  statuses: RuntimeStatuses
): RelayedWslCopies | undefined {
  const directHostByRelayedHost = selectDirectHostByRelayedHost(state, statuses)
  if (directHostByRelayedHost.size === 0) {
    return undefined
  }
  const ownership = getWindowOwnershipIndex()
  const inputs = [
    directHostByRelayedHost,
    ownership,
    ...SEAM_IN_USE_FIELDS.map((field) => state[field]),
    ownership.ownerByProject.size > 0 ? selectWorktreesByRepo(state) : null
  ]
  if (latest && sameInputs(latest.inputs, inputs)) {
    return latest.copies
  }
  const inUseIdentities = identitiesInUse(state, ownership, directHostByRelayedHost)
  const previous = latest?.copies
  const unchanged =
    previous?.directHostByRelayedHost === directHostByRelayedHost &&
    previous.inUseIdentities.size === inUseIdentities.size &&
    [...inUseIdentities].every((identity) => previous.inUseIdentities.has(identity))
  latest = {
    inputs,
    copies: unchanged ? previous : { directHostByRelayedHost, inUseIdentities }
  }
  return latest.copies
}

function subscribeRelayedWslCopies(listener: () => void): () => void {
  const stops = [
    subscribeRelayedWslHosts(listener),
    subscribeWindowOwnershipSnapshot(listener),
    appRuntimeStatusSubscriptions().subscribeStatuses(listener),
    subscribeAppStoreKeys(
      ['runtimeEnvironments', 'worktreesByRepo', ...SEAM_IN_USE_FIELDS],
      listener
    )
  ]
  return () => stops.forEach((stop) => stop())
}

const currentRelayedWslCopies = (): RelayedWslCopies | undefined =>
  readRelayedWslCopies(useAppStore.getState(), readRuntimeStatuses())

export function useRelayedWslCopies(): RelayedWslCopies | undefined {
  return useSyncExternalStore(
    subscribeRelayedWslCopies,
    currentRelayedWslCopies,
    currentRelayedWslCopies
  )
}

export function useWithoutRelayedWslCopies(rows: readonly Worktree[]): readonly Worktree[] {
  const copies = useRelayedWslCopies()
  return useMemo(
    () => withoutRelayedWslCopies(rows, getWorktreeHostIdentity, copies),
    [rows, copies]
  )
}
