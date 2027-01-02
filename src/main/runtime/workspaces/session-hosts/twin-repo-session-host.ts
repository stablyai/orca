import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { WORKSPACE_SESSION_FIELD_OWNERSHIP } from '#shared/workspace-session/workspace-session-host-field-ownership'
import {
  contestedPartitionHosts,
  pickPrimaryHostForClaims
} from '#shared/workspace-session/workspace-session-contested-primary-host'
import { worktreeWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  cachedWorktreeHostId,
  diffTwinRouteListingTokens,
  twinRepoRouteListingToken,
  type CachedWorktreeHost
} from './twin-repo-route-token'

export {
  cachedWorktreeHostId,
  diffTwinRouteListingTokens,
  twinRepoRouteListingToken,
  type CachedWorktreeHost
}

type TwinRepoStore = Pick<RuntimeStore, 'getWorkspaceSession' | 'getWorkspaceSessionHostIds'>

const WORKTREE_KEYED_FIELDS = new Set(
  Object.entries(WORKSPACE_SESSION_FIELD_OWNERSHIP)
    .filter(
      (entry): entry is [keyof WorkspaceSessionState, 'worktreeKeyed'] =>
        entry[1] === 'worktreeKeyed'
    )
    .map(([field]) => field)
)

export function partitionHoldsWorktree(
  session: WorkspaceSessionState | undefined,
  worktreeId: string
): boolean {
  const workspaceKey = worktreeWorkspaceKey(worktreeId)
  for (const field of WORKTREE_KEYED_FIELDS) {
    const record: unknown = session?.[field]
    if (
      typeof record === 'object' &&
      record !== null &&
      (Object.hasOwn(record, worktreeId) || Object.hasOwn(record, workspaceKey))
    ) {
      return true
    }
  }
  return false
}

const EMPTY_LISTED_HOSTS: readonly ExecutionHostId[] = []
// Indexed once per worktree snapshot so twin-repo route rebuilds stay O(W).
const listedHostsByWorktreeCache = new WeakMap<
  readonly CachedWorktreeHost[],
  { length: number; byId: ReadonlyMap<string, readonly ExecutionHostId[]> }
>()

function listedHostsIndex(
  cachedWorktrees: readonly CachedWorktreeHost[]
): ReadonlyMap<string, readonly ExecutionHostId[]> {
  const cached = listedHostsByWorktreeCache.get(cachedWorktrees)
  if (cached && cached.length === cachedWorktrees.length) {
    return cached.byId
  }
  const byId = new Map<string, ExecutionHostId[]>()
  for (const worktree of cachedWorktrees) {
    const hostId = cachedWorktreeHostId(worktree)
    if (!hostId) {
      continue
    }
    const { id } = worktree
    const hosts = byId.get(id)
    if (hosts) {
      hosts.push(hostId)
    } else {
      byId.set(id, [hostId])
    }
  }
  for (const [id, hosts] of byId) {
    byId.set(id, contestedPartitionHosts(hosts))
  }
  listedHostsByWorktreeCache.set(cachedWorktrees, { length: cachedWorktrees.length, byId })
  return byId
}

function listedHostsForWorktree(
  cachedWorktrees: readonly CachedWorktreeHost[] | null,
  worktreeId: string
): readonly ExecutionHostId[] {
  if (!cachedWorktrees || cachedWorktrees.length === 0) {
    return EMPTY_LISTED_HOSTS
  }
  return listedHostsIndex(cachedWorktrees).get(worktreeId) ?? EMPTY_LISTED_HOSTS
}

/** Match window save routing for same-id repos: prefer holding partitions unless listing contradicts them, use shared primary for duplicates, then runtime owner or local fallback. */
export function resolveTwinRepoSessionHostId(
  store: TwinRepoStore,
  repos: readonly Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>[],
  repoId: string,
  worktreeId: string,
  cachedWorktrees: readonly CachedWorktreeHost[] | null
): ExecutionHostId | null {
  const twins = contestedPartitionHosts(
    repos.filter((repo) => repo.id === repoId).map((repo) => getRepoExecutionHostId(repo))
  )
  if (twins.length < 2) {
    return null
  }
  const listed = listedHostsForWorktree(cachedWorktrees, worktreeId)
  const saved = [
    ...new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID, ...store.getWorkspaceSessionHostIds()])
  ].filter((hostId) => partitionHoldsWorktree(store.getWorkspaceSession(hostId), worktreeId))
  if (saved.length > 0) {
    const savedPrimary = pickPrimaryHostForClaims(saved)
    if (listed.length === 0 || listed.includes(savedPrimary)) {
      return savedPrimary
    }
  }
  if (listed.length > 1) {
    return pickPrimaryHostForClaims(listed)
  }
  const runtimeOwners = listed.filter((hostId) => parseExecutionHostId(hostId)?.kind === 'runtime')
  return runtimeOwners.length === 1 ? runtimeOwners[0]! : LOCAL_EXECUTION_HOST_ID
}
