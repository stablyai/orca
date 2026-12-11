import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { WORKSPACE_SESSION_FIELD_OWNERSHIP } from '../../../../shared/workspace-session/workspace-session-host-field-ownership'
import {
  contestedPartitionHosts,
  pickPrimaryHostForClaims
} from '../../../../shared/workspace-session/workspace-session-contested-primary-host'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

export { diffTwinRouteListingTokens, twinRepoRouteListingToken } from './twin-repo-route-token'

export type CachedWorktreeHost = Pick<Worktree, 'id' | 'hostId' | 'runtimeOwnerEnvironmentId'>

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

export function cachedWorktreeHostId(worktree: CachedWorktreeHost): ExecutionHostId | null {
  const runtimeOwner = worktree.runtimeOwnerEnvironmentId?.trim()
  return runtimeOwner
    ? toRuntimeExecutionHostId(runtimeOwner)
    : (parseExecutionHostId(worktree.hostId)?.id ?? null)
}

const listedHostsByWorktreeCache = new WeakMap<
  readonly CachedWorktreeHost[],
  Map<string, ExecutionHostId[]>
>()

function listedHostsForWorktree(
  cachedWorktrees: readonly CachedWorktreeHost[] | null,
  worktreeId: string
): ExecutionHostId[] {
  if (!cachedWorktrees || cachedWorktrees.length === 0) {
    return []
  }
  let index = listedHostsByWorktreeCache.get(cachedWorktrees)
  if (!index) {
    index = new Map()
    for (const worktree of cachedWorktrees) {
      const hostId = cachedWorktreeHostId(worktree)
      if (!hostId) {
        continue
      }
      let hosts = index.get(worktree.id)
      if (!hosts) {
        hosts = [hostId]
        index.set(worktree.id, hosts)
      } else {
        hosts.push(hostId)
      }
    }
    listedHostsByWorktreeCache.set(cachedWorktrees, index)
  }
  const hosts = index.get(worktreeId)
  return hosts ? contestedPartitionHosts(hosts) : []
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
    ...new Set<ExecutionHostId>([
      LOCAL_EXECUTION_HOST_ID,
      ...(store.getWorkspaceSessionHostIds?.() ?? [])
    ])
  ].filter((hostId) => partitionHoldsWorktree(store.getWorkspaceSession?.(hostId), worktreeId))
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
