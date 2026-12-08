// The last host routing, kept while its inputs are the same records.
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { recordLayoutFallback } from '../../../../../shared/workspace-layout/layout-fallback-counters'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { verifyMemoizedHostRouting } from '@/runtime/workspace-layout/testing/renderer-memo-oracles'
import {
  createReposSessionOwnershipProjection,
  createWorktreesSessionOwnershipProjection
} from '../ownership/worktree-catalog-ownership-equality'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { workspaceSessionPartitionHostId } from '../../../../../shared/workspace-session/workspace-session-partition-owner'
import {
  parseWorkspaceKey,
  normalizeWorkspaceSessionKeyToWorkspaceId as normalizeWorkspaceSessionKeyToWorktreeId
} from '../../../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import {
  catalogReattributedAwayFrom,
  indexWorktreeHostClaims
} from './workspace-session-host-contention'
import {
  contestedPartitionHosts,
  pickPrimaryHostForClaims
} from '../../../../../shared/workspace-session/workspace-session-contested-primary-host'
import { indexWorkspaceRuntimeHostOwnership } from '../ownership/workspace-runtime-host-ownership'
import {
  tryUpdateRoutingIndexesIncrementally,
  type RoutingInternalIndexes
} from './host-session-routing-incremental'
import type { HostPersistenceState, HostSessionRouting } from './workspace-session-host-persistence'

/** Everything routing reads; the memo holds only these, never the whole store state. */
export type HostRoutingState = Pick<
  HostPersistenceState,
  | 'repos'
  | 'worktreesByRepo'
  | 'contestedPrimaryHostBySessionKey'
  | 'restoredRuntimeHostIdByWorkspaceSessionKey'
  | 'folderWorkspaces'
  | 'projectGroups'
  | 'hydratedRuntimeSessionHostIds'
  | 'contestedHostWorkspaceSessions'
>

const projectRepos = createReposSessionOwnershipProjection<HostRoutingState['repos']>()
const projectWorktrees =
  createWorktreesSessionOwnershipProjection<HostRoutingState['worktreesByRepo']>()

function routingStateOf(state: HostPersistenceState): HostRoutingState {
  return {
    repos: projectRepos(state.repos),
    worktreesByRepo: projectWorktrees(selectWorktreesByRepo(state)),
    contestedPrimaryHostBySessionKey: state.contestedPrimaryHostBySessionKey,
    restoredRuntimeHostIdByWorkspaceSessionKey: state.restoredRuntimeHostIdByWorkspaceSessionKey,
    folderWorkspaces: selectFolderWorkspaces(state),
    projectGroups: state.projectGroups,
    hydratedRuntimeSessionHostIds: state.hydratedRuntimeSessionHostIds,
    contestedHostWorkspaceSessions: state.contestedHostWorkspaceSessions
  }
}

const ROUTING_FIELDS = [
  'repos',
  'worktreesByRepo',
  'contestedPrimaryHostBySessionKey',
  'restoredRuntimeHostIdByWorkspaceSessionKey',
  'folderWorkspaces',
  'projectGroups',
  'hydratedRuntimeSessionHostIds',
  'contestedHostWorkspaceSessions'
] as const satisfies readonly (keyof HostRoutingState)[]

let last: {
  inputs: HostRoutingState
  routing: HostSessionRouting
  indexes: RoutingInternalIndexes | null
} | null = null

export function memoizedHostSessionRouting(
  state: HostPersistenceState,
  build: (state: HostRoutingState) => HostSessionRouting
): HostSessionRouting {
  const inputs = routingStateOf(state)
  if (last && ROUTING_FIELDS.every((field) => inputs[field] === last?.inputs[field])) {
    if (
      ORCA_LAYOUT_OWNER_IS_MAIN &&
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test')
    ) {
      verifyMemoizedHostRouting(inputs, last.routing, build)
    }
    return last.routing
  }
  if (ORCA_LAYOUT_OWNER_IS_MAIN && last?.indexes && build === buildHostSessionRoutingFresh) {
    const nextIndexes = tryUpdateRoutingIndexesIncrementally(last.inputs, last.indexes, inputs)
    if (nextIndexes) {
      const routing = createHostSessionRoutingFromIndexes(inputs, nextIndexes)
      if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
        verifyMemoizedHostRouting(inputs, routing, build)
      }
      last = { inputs, routing, indexes: nextIndexes }
      return routing
    }
  }
  recordLayoutFallback('renderer_save.host_routing_rebuild')
  if (build === buildHostSessionRoutingFresh) {
    const built = buildHostSessionRoutingWithIndexes(inputs)
    last = { inputs, routing: built.routing, indexes: built.indexes }
    return built.routing
  }
  const routing = build(inputs)
  last = { inputs, routing, indexes: null }
  return routing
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
  const workspace = selectFolderWorkspaces(state)?.find(
    (entry) => entry.id === scope.folderWorkspaceId
  )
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

function createHostSessionRoutingFromIndexes(
  state: HostRoutingState,
  indexes: RoutingInternalIndexes
): HostSessionRouting {
  const {
    repoHostById,
    claims,
    restoredPrimaryByWorktreeId,
    repoIdByWorktreeId,
    runtimeHostIdByWorktreeId
  } = indexes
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

function buildHostSessionRoutingWithIndexes(state: HostRoutingState): {
  routing: HostSessionRouting
  indexes: RoutingInternalIndexes
} {
  const worktreesByRepo = selectWorktreesByRepo(state)
  const repoHostById = buildRepoHostById(state.repos)
  const claims = new Map<string, Set<ExecutionHostId>>()
  for (const [id, hosts] of indexWorktreeHostClaims(worktreesByRepo, repoHostById)) {
    claims.set(id, new Set(hosts))
  }
  const restoredPrimaryByWorktreeId = new Map<string, ExecutionHostId>()
  for (const [key, hostId] of Object.entries(state.contestedPrimaryHostBySessionKey ?? {})) {
    restoredPrimaryByWorktreeId.set(normalizeWorkspaceSessionKeyToWorktreeId(key), hostId)
  }
  const { repoIdByWorktreeId, runtimeHostIdByWorktreeId } =
    indexWorkspaceRuntimeHostOwnership(worktreesByRepo)
  const indexes: RoutingInternalIndexes = {
    repoHostById,
    claims,
    restoredPrimaryByWorktreeId,
    repoIdByWorktreeId,
    runtimeHostIdByWorktreeId
  }
  return { routing: createHostSessionRoutingFromIndexes(state, indexes), indexes }
}

/** Route all nonlocal hosts to their own partitions, matching main; local-only SSH writes created split ownership/read-as-absence (#12721/#12723). Contested IDs retain one primary plus parked co-claimants. */
export function buildHostSessionRoutingFresh(state: HostRoutingState): HostSessionRouting {
  return buildHostSessionRoutingWithIndexes(state).routing
}
