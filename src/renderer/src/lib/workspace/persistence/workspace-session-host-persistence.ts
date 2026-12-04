import type { Repo } from '../../../../../shared/repository/repo-types'
import { memoizedHostSessionRouting, type HostRoutingState } from './host-session-routing-memo'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { workspaceSessionPartitionHostId } from '../../../../../shared/workspace-session/workspace-session-partition-owner'
import { GLOBAL_WORKSPACE_SESSION_FIELDS } from '../../../../../shared/workspace-session/workspace-session-host-field-ownership'
import {
  parseWorkspaceKey,
  normalizeWorkspaceSessionKeyToWorkspaceId as normalizeWorkspaceSessionKeyToWorktreeId
} from '../../../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import {
  attachHostSessionShadow,
  indexWorktreeHostClaims,
  type HostSessionWriteMode,
  type WorktreeHostClaims
} from './workspace-session-host-contention'
import {
  contestedPartitionHosts,
  pickPrimaryHostForClaims
} from '../../../../../shared/workspace-session/workspace-session-contested-primary-host'
import {
  nonLocalHostSessionEntries,
  splitWorkspaceSessionByHost,
  type HostSessionSlices,
  type HostIdByWorktreeId
} from './workspace-session-host-split'
import {
  indexWorkspaceRuntimeHostOwnership,
  type WorkspaceRuntimeOwnerProjection
} from '../ownership/workspace-runtime-host-ownership'
import {
  buildWorktreeIdByTabId,
  extendWorktreeIdByTabId,
  type WorkspaceTabOwnerCatalog
} from '../../../../../shared/workspace-session/workspace-session-host-records'
import {
  windowAcknowledgedSessionEntries,
  type AcknowledgedWorkspaceSessionEntries
} from './workspace-session-acknowledged-entries'
import {
  patchHostSlice,
  routedSessionHostIds,
  type SessionApi
} from './workspace-session-host-entries-write'
import {
  afterDesktopRelayProbe,
  probeDesktopRelays,
  desktopRelayWriteFor,
  replaceDesktopRelays
} from './desktop-relay-writes'
import {
  planDesktopRelayWrite,
  slicedHostIds,
  setSnapshotsWithRelays,
  settleSessionWrites,
  type SessionWriteOutcome,
  type SnapshotSetApi
} from './desktop-relay-write-plan'
import type { DesktopRelayWrite } from '../../../../../shared/workspace-session/desktop-relay-write'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { settleWindowLayoutCopies, withMainOwnedView } from './main-owned-session-saves'

export type HostPersistenceState = WorkspaceTabOwnerCatalog & {
  repos: readonly Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>[]
  projectGroups?: readonly { id: string; executionHostId?: string | null }[]
  folderWorkspaces?: readonly {
    id: string
    projectGroupId: string
    executionHostId?: ExecutionHostId | null
  }[]
  worktreesByRepo: Record<string, readonly WorkspaceRuntimeOwnerProjection[]>
  restoredRuntimeHostIdByWorkspaceSessionKey?: Record<string, ExecutionHostId>
  hydratedRuntimeSessionHostIds?: readonly ExecutionHostId[]
  /** Entries a co-claimant host lost to the primary of a contested workspace id; written straight
   *  back to their own partition so the primary's write cannot erase them. */
  contestedHostWorkspaceSessions?: HostSessionSlices
  /** Partition each restored session key was read from. Routing honours it so a write returns rows
   *  to their own partition instead of re-deriving an owner the read never agreed to. */
  contestedPrimaryHostBySessionKey?: Record<string, ExecutionHostId>
}

export type { SessionApi }

type DurableSessionApi = SessionApi & SnapshotSetApi & { flush: () => Promise<void> }

export type WorkspaceSessionHostSnapshot = {
  state: WorkspaceSessionState
  hostId?: ExecutionHostId
  /** Main-owned layouts: the window's view record of the partition; `state` then carries no layout fields. */
  view?: WindowViewRecord
}

function getRestoredRuntimeHostId(
  owners: Record<string, ExecutionHostId> | undefined,
  key: string
): ExecutionHostId | null {
  const hostId = owners?.[key]
  return hostId && parseExecutionHostId(hostId)?.kind === 'runtime' ? hostId : null
}

function getFolderWorkspacePartitionHostId(state: HostRoutingState, key: string): ExecutionHostId {
  const scope = parseWorkspaceKey(key)
  if (scope?.type !== 'folder') {
    return LOCAL_EXECUTION_HOST_ID
  }
  const workspace = state.folderWorkspaces?.find((entry) => entry.id === scope.folderWorkspaceId)
  const group = workspace
    ? state.projectGroups?.find((entry) => entry.id === workspace.projectGroupId)
    : null
  const parsed = parseExecutionHostId(workspace?.executionHostId ?? group?.executionHostId)
  if (parsed) {
    // Why: every non-local kind owns its own partition, matching main's getPreferredHostId (#12723).
    return parsed.id
  }
  if (workspace && group) {
    // Once folder/group catalogs hydrate, absent runtime ownership means authoritative local/SSH, not a startup gap.
    return LOCAL_EXECUTION_HOST_ID
  }
  // Read source outranks runtime-only maps: SSH folder rows must not spill local before catalog hydration.
  const restoredHostId =
    state.contestedPrimaryHostBySessionKey?.[key] ??
    getRestoredRuntimeHostId(state.restoredRuntimeHostIdByWorkspaceSessionKey, key)
  return restoredHostId ?? LOCAL_EXECUTION_HOST_ID
}

export type HostSessionRouting = {
  hostIdByWorktreeId: HostIdByWorktreeId
  claims: WorktreeHostClaims
}

function buildRepoHostById(
  repos: HostPersistenceState['repos']
): Map<string, ExecutionHostId | null> {
  const repoHostById = new Map<string, ExecutionHostId | null>()
  for (const repo of repos) {
    const hostId = getRepoExecutionHostId(repo)
    const existing = repoHostById.get(repo.id)
    // Repo IDs can collide across hosts; ambiguous repo-only owners must not let runtime placeholders take local sessions.
    repoHostById.set(repo.id, existing === undefined ? hostId : existing === hostId ? hostId : null)
  }
  return repoHostById
}

/** True only when the catalog positively says `hostId` no longer holds the workspace. An id the
 *  catalog cannot speak for yet keeps its restored partition — the same rule the shadow uses. */
function catalogReattributedAwayFrom(
  claims: WorktreeHostClaims,
  worktreeId: string,
  hostId: ExecutionHostId
): boolean {
  const claimed = claims.get(worktreeId)
  return Boolean(claimed) && !contestedPartitionHosts(claimed ?? []).includes(hostId)
}

export function buildHostSessionRouting(state: HostPersistenceState): HostSessionRouting {
  return ORCA_LAYOUT_OWNER_IS_MAIN
    ? memoizedHostSessionRouting(state, buildHostSessionRoutingFresh)
    : buildHostSessionRoutingFresh(state)
}

/** Route all nonlocal hosts to their own partitions, matching main; local-only SSH writes created split ownership/read-as-absence (#12721/#12723). Contested IDs retain one primary plus parked co-claimants. */
function buildHostSessionRoutingFresh(state: HostRoutingState): HostSessionRouting {
  const repoHostById = buildRepoHostById(state.repos)
  const claims = indexWorktreeHostClaims(state.worktreesByRepo, repoHostById)
  const restoredPrimaryByWorktreeId = new Map<string, ExecutionHostId>()
  for (const [key, hostId] of Object.entries(state.contestedPrimaryHostBySessionKey ?? {})) {
    restoredPrimaryByWorktreeId.set(normalizeWorkspaceSessionKeyToWorktreeId(key), hostId)
  }
  const { repoIdByWorktreeId, runtimeHostIdByWorktreeId } = indexWorkspaceRuntimeHostOwnership(
    state.worktreesByRepo
  )

  const resolveHostId = (worktreeId: string): ExecutionHostId => {
    const workspaceScope = parseWorkspaceKey(worktreeId)
    if (workspaceScope?.type === 'folder') {
      return getFolderWorkspacePartitionHostId(state, worktreeId)
    }
    const rawWorktreeId =
      workspaceScope?.type === 'worktree' ? workspaceScope.worktreeId : worktreeId
    const restoredPrimary =
      state.contestedPrimaryHostBySessionKey?.[worktreeId] ??
      restoredPrimaryByWorktreeId.get(rawWorktreeId)
    if (restoredPrimary && !catalogReattributedAwayFrom(claims, rawWorktreeId, restoredPrimary)) {
      // Honor the read source first; recomputing can move rows between hosts’ partitions.
      return restoredPrimary
    }
    const claimed = claims.get(rawWorktreeId)
    if (claimed && claimed.size > 1) {
      // Use separable storage partitions, not claimant count: collapsed claimants sharing local/SSH blob keep normal routing.
      const partitions = contestedPartitionHosts(claimed)
      if (partitions.length > 1) {
        return pickPrimaryHostForClaims(partitions)
      }
    }
    const worktreeHostId = runtimeHostIdByWorktreeId.get(rawWorktreeId)
    if (runtimeHostIdByWorktreeId.has(rawWorktreeId) && !worktreeHostId) {
      // Why: a bare worktree id whose claimants the catalog cannot name apart stays local.
      return LOCAL_EXECUTION_HOST_ID
    }
    if (worktreeHostId) {
      return worktreeHostId
    }
    const repoId = repoIdByWorktreeId.get(rawWorktreeId) ?? getRepoIdFromWorktreeId(rawWorktreeId)
    const repoHostId = repoId ? repoHostById.get(repoId) : undefined
    if (!repoHostId) {
      return LOCAL_EXECUTION_HOST_ID
    }
    return workspaceSessionPartitionHostId(repoHostId)
  }
  // Routing reads only the captured state, and many tab and pane keys share a workspace: resolve each once.
  const hostByWorktreeId = new Map<string, ExecutionHostId>()
  const hostIdByWorktreeId = (worktreeId: string): ExecutionHostId => {
    let hostId = hostByWorktreeId.get(worktreeId)
    if (hostId === undefined) {
      hostId = resolveHostId(worktreeId)
      hostByWorktreeId.set(worktreeId, hostId)
    }
    return hostId
  }
  return { hostIdByWorktreeId, claims }
}

export function buildHostIdByWorktreeId(state: HostPersistenceState): HostIdByWorktreeId {
  return buildHostSessionRouting(state).hostIdByWorktreeId
}

/** Partition a session for writing: route each entry to its owner host, then restore the parked
 *  rows of every host that lost a contested id so this write cannot erase them. */
function splitWorkspaceSessionForWrite(
  payload: WorkspaceSessionState,
  state: HostPersistenceState,
  mode: HostSessionWriteMode
): HostSessionSlices {
  if (
    mode === 'patch' &&
    Object.keys(payload).every((field) =>
      GLOBAL_WORKSPACE_SESSION_FIELDS.some((globalField) => globalField === field)
    )
  ) {
    return splitWorkspaceSessionByHost(payload, () => LOCAL_EXECUTION_HOST_ID)
  }
  const routing = buildHostSessionRouting(state)
  const catalogRuntimeHostIds = new Set(state.repos.map((repo) => getRepoExecutionHostId(repo)))
  // A patch replaces fields fieldwise, so a host whose last entry went needs the emptied field. Only a
  // partition this window loaded and still catalogs is one its state speaks for in full.
  // The contested shadow restores only worktree-keyed rows, so a host holding parked rows keeps today's rule.
  const emptyContainerHostIds =
    mode === 'patch'
      ? (state.hydratedRuntimeSessionHostIds ?? []).filter(
          (hostId) =>
            catalogRuntimeHostIds.has(hostId) && !state.contestedHostWorkspaceSessions?.[hostId]
        )
      : []
  // Use live tab catalogs for layouts-only patches; payload-only routing loses remote park scrollback in local pruning (#21295).
  const worktreeIdByTabId = extendWorktreeIdByTabId(buildWorktreeIdByTabId(payload), state)
  const slices = splitWorkspaceSessionByHost(payload, routing.hostIdByWorktreeId, {
    worktreeIdByTabId,
    emptyContainerHostIds
  })
  attachHostSessionShadow(slices, state.contestedHostWorkspaceSessions, routing.claims, mode)
  return slices
}

/** Split patches by owner. localWrite orders SSH upload; written waits for all partitions and rejects failures so callers requeue fields. */
export function patchWorkspaceSessionByHost(
  api: SessionApi,
  patch: WorkspaceSessionPatch,
  state: HostPersistenceState,
  acknowledged?: AcknowledgedWorkspaceSessionEntries
): { localWrite: Promise<void>; written: Promise<SessionWriteOutcome | void> } {
  const retry = () => patchWorkspaceSessionByHost(api, patch, state, acknowledged)
  const afterProbe = afterDesktopRelayProbe(api, patch, retry)
  if (afterProbe) {
    return afterProbe
  }
  const slices = splitWorkspaceSessionForWrite(patch as WorkspaceSessionState, state, 'patch')
  const relays = desktopRelayWriteFor(api, patch, slices, state)
  const routed = routedSessionHostIds(state, slices)
  acknowledged?.retainHosts(routed)
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    settleWindowLayoutCopies(patch, slices, routed)
  }
  // A host's relay ids ride with its entries patch, so main publishes them together once.
  const relayPlan =
    relays &&
    planDesktopRelayWrite(
      api,
      relays,
      acknowledged && api.patchEntries ? slicedHostIds(slices) : new Set()
    )
  const local = (slices[LOCAL_EXECUTION_HOST_ID] ?? patch) as WorkspaceSessionPatch
  const carriedLocal = relayPlan?.carried.get(LOCAL_EXECUTION_HOST_ID)
  const localSlice = patchHostSlice(api, local, LOCAL_EXECUTION_HOST_ID, acknowledged, carriedLocal)
  const localWrite = localSlice.then(() => {})
  const hostWrites = nonLocalHostSessionEntries(slices).map(([hostId, slice]) =>
    patchHostSlice(api, slice, hostId, acknowledged, relayPlan?.carried.get(hostId)).catch(
      (err: unknown) => {
        console.warn(`[session] host partition patch failed for ${hostId}:`, err)
        throw err
      }
    )
  )
  // After the partition patches, so main applies relay ids to the rows they just wrote.
  const separate = relayPlan?.sendRest()
  const written = settleSessionWrites([localSlice, ...hostWrites, separate], relayPlan)
  // Why: a host failure must not surface as an unhandled rejection on the upload chain's promise.
  localWrite.catch(() => {})
  return { localWrite, written }
}

/** Write full snapshots to each owner and force main to disk; request/reply lifecycle receipts represent durability, unlike debounced UI updates. */
export async function persistWorkspaceSessionByHost(
  api: DurableSessionApi,
  payload: WorkspaceSessionState,
  state: HostPersistenceState
): Promise<void> {
  const separate = await probeDesktopRelays(api)
  const { snapshots, desktopRelays } = buildWorkspaceSessionHostSnapshots(payload, state, separate)
  await setSnapshotsWithRelays(api, snapshots, desktopRelays)
  await api.flush()
}

/** Build local-first full-session snapshots for the beforeunload / quit paths. With
 *  `relaysSeparate`, the relay ids leave them for one write main applies by ownership. */
export function buildWorkspaceSessionHostSnapshots(
  payload: WorkspaceSessionState,
  state: HostPersistenceState,
  relaysSeparate = false
): { snapshots: WorkspaceSessionHostSnapshot[]; desktopRelays: DesktopRelayWrite | null } {
  // Why 'replace': quit snapshots are applied as full partition sets.
  const slices = splitWorkspaceSessionForWrite(payload, state, 'replace')
  const desktopRelays = relaysSeparate ? replaceDesktopRelays(slices, state) : null
  // They replace main's copy, including when the unload is vetoed and the window stays.
  windowAcknowledgedSessionEntries.forget()
  const snapshots: WorkspaceSessionHostSnapshot[] = [
    { state: slices[LOCAL_EXECUTION_HOST_ID] ?? payload },
    ...nonLocalHostSessionEntries(slices).map(([hostId, hostState]) => ({
      state: hostState,
      hostId
    }))
  ]
  return {
    desktopRelays,
    snapshots: ORCA_LAYOUT_OWNER_IS_MAIN ? snapshots.map(withMainOwnedView) : snapshots
  }
}
