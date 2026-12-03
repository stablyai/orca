import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { MAX_LAYOUT_CACHE_ORACLE_WORKSPACES } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { contestedPartitionHosts } from '../../../../shared/workspace-session/workspace-session-contested-primary-host'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from '../../terminal/surface/layout-cache-oracle-gate'
import {
  cachedWorktreeHostId,
  pickTwinRepoHostId,
  WORKTREE_KEYED_FIELDS,
  type CachedWorktreeHost,
  type TwinRepoHostRow,
  type TwinRepoStore
} from './twin-repo-session-host-index'
import { resolveTwinRepoSessionHostIdCached } from './twin-repo-session-host-memo'

export type { CachedWorktreeHost, TwinRepoHostRow }

export function partitionHoldsWorktree(
  session: WorkspaceSessionState | undefined,
  worktreeId: string
): boolean {
  if (!session) {
    return false
  }
  const workspaceKey = worktreeWorkspaceKey(worktreeId)
  for (let i = 0; i < WORKTREE_KEYED_FIELDS.length; i += 1) {
    const record: unknown = session[WORKTREE_KEYED_FIELDS[i]!]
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

function resolveTwinRepoSessionHostIdUncached(
  store: TwinRepoStore,
  repos: readonly TwinRepoHostRow[],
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
  const listed = contestedPartitionHosts(
    (cachedWorktrees ?? [])
      .filter((worktree) => worktree.id === worktreeId)
      .map(cachedWorktreeHostId)
      .filter((hostId): hostId is ExecutionHostId => hostId !== null)
  )
  const saved = [
    ...new Set<ExecutionHostId>([
      LOCAL_EXECUTION_HOST_ID,
      ...(store.getWorkspaceSessionHostIds?.() ?? [])
    ])
  ].filter((hostId) => partitionHoldsWorktree(store.getWorkspaceSession?.(hostId), worktreeId))
  return pickTwinRepoHostId(saved, listed)
}

/** Verify cached twin-repo routing against an uncached full recompute when the layout cache oracle is enabled. */
export function verifyTwinRepoSessionHostId(
  actual: ExecutionHostId | null,
  store: TwinRepoStore,
  repos: readonly TwinRepoHostRow[],
  repoId: string,
  worktreeId: string,
  cachedWorktrees: readonly CachedWorktreeHost[] | null
): void {
  if (
    repos.length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES ||
    (cachedWorktrees?.length ?? 0) > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const expected = resolveTwinRepoSessionHostIdUncached(
    store,
    repos,
    repoId,
    worktreeId,
    cachedWorktrees
  )
  if (actual !== expected) {
    failMainLayoutCacheOracle('twin-repo-session-host', `repo=${repoId} worktree=${worktreeId}`, [
      `hostId: cached ${JSON.stringify(actual)} != full ${JSON.stringify(expected)}`
    ])
  }
}

/** Resolve twin-repo host for RuntimeWorkspaceSessionController using keyed repo registrations when available. */
export function resolveControllerTwinRepoHostId(
  store: RuntimeStore,
  repoId: string,
  worktreeId: string,
  repos: readonly TwinRepoHostRow[] | undefined,
  getCachedWorktrees?: () => readonly CachedWorktreeHost[] | null
): ExecutionHostId | null {
  if (!repos && store.getRepoRegistrations) {
    const registrations = store.getRepoRegistrations(repoId)
    const resolved =
      registrations.length < 2
        ? null
        : resolveTwinRepoSessionHostId(
            store,
            registrations,
            repoId,
            worktreeId,
            getCachedWorktrees?.() ?? null
          )
    if (
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      isMainLayoutCacheOracleEnabled() &&
      store.getRepos
    ) {
      verifyTwinRepoSessionHostId(
        resolved,
        store,
        store.getRepos(),
        repoId,
        worktreeId,
        getCachedWorktrees?.() ?? null
      )
    }
    return resolved
  }
  // Only registered repos can have twins; avoid hydrating the inventory on every routing lookup.
  const inventory = repos ?? (store.getRepo?.(repoId) ? store.getRepos?.() : undefined)
  return inventory
    ? resolveTwinRepoSessionHostId(
        store,
        inventory,
        repoId,
        worktreeId,
        getCachedWorktrees?.() ?? null
      )
    : null
}

/** Match window save routing for same-id repos: prefer holding partitions unless listing contradicts them, use shared primary for duplicates, then runtime owner or local fallback. */
export function resolveTwinRepoSessionHostId(
  store: TwinRepoStore,
  repos: readonly TwinRepoHostRow[],
  repoId: string,
  worktreeId: string,
  cachedWorktrees: readonly CachedWorktreeHost[] | null
): ExecutionHostId | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return resolveTwinRepoSessionHostIdUncached(store, repos, repoId, worktreeId, cachedWorktrees)
  }
  const result = resolveTwinRepoSessionHostIdCached(
    store,
    repos,
    repoId,
    worktreeId,
    cachedWorktrees
  )
  if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    isMainLayoutCacheOracleEnabled()
  ) {
    verifyTwinRepoSessionHostId(result, store, repos, repoId, worktreeId, cachedWorktrees)
  }
  return result
}
