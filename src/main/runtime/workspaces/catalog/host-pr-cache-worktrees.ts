import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { splitWorktreeId } from '#shared/worktree/id'
import type { Worktree } from '#shared/worktree/types'
import {
  repoIdsWithCachedOpenPR,
  type HostPRBackfillTargetOptions
} from '../../../github/pull-requests/refresh/host-pr-cache-read'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktreeCatalog } from './resolved-worktree-catalog'
import { runtimeVisibleRepos } from './runtime-visible-catalog'
import { createScopedWorktreeReads } from './scoped-worktree-row-resolution'

/** Rows PR cache backfill reads; targeted calls resolve only the requested repos so slow unrelated repos cannot stall them. */
export async function listHostPRCacheWorktrees(
  store: RuntimeStore | null,
  worktreeCatalog: Pick<ResolvedWorktreeCatalog, 'isFresh' | 'resolveScopedId' | 'snapshot'>,
  worktreeIds?: readonly string[],
  options?: HostPRBackfillTargetOptions
): Promise<{ worktrees: readonly Worktree[]; repos: Repo[] }> {
  const repos = runtimeVisibleRepos(store)
  if (worktreeIds === undefined) {
    return { worktrees: (await worktreeCatalog.snapshot()).worktrees, repos }
  }
  if (worktreeIds.length === 0) {
    return { worktrees: [], repos: [] }
  }
  if (worktreeCatalog.isFresh()) {
    return { worktrees: (await worktreeCatalog.snapshot()).worktrees, repos }
  }
  const prCache = store?.getGitHubCache().pr
  const openPrRepoIds = prCache
    ? repoIdsWithCachedOpenPR(
        repos,
        prCache,
        options?.includeClosedUnlinked ? { includeClosed: true } : undefined
      )
    : null
  const targetRepoIds = new Set<string>()
  const uniqueIds: string[] = []
  const seen = new Set<string>()
  for (const id of worktreeIds) {
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    const repoId = splitWorktreeId(id)?.repoId
    const meta = store
      ? (readWorktreeMetaForHost(store, id, LOCAL_EXECUTION_HOST_ID) ?? store.getWorktreeMeta(id))
      : undefined
    // Cleanup has already bounded the selected cold bot branches.
    if (
      meta &&
      !options?.discoverBranches?.has(id) &&
      (typeof meta.linkedPR !== 'number' || meta.linkedPR <= 0) &&
      (!repoId || !openPrRepoIds?.has(repoId))
    ) {
      continue
    }
    if (repoId) {
      targetRepoIds.add(repoId)
    }
    uniqueIds.push(id)
  }
  if (uniqueIds.length === 0) {
    return { worktrees: [], repos: [] }
  }
  const targetRepos = repos.filter((repo) => targetRepoIds.has(repo.id))
  const reads = createScopedWorktreeReads()
  const resolved = await Promise.all(
    uniqueIds.map((id) => worktreeCatalog.resolveScopedId(id, LOCAL_EXECUTION_HOST_ID, reads))
  )
  return {
    worktrees: resolved.filter((worktree): worktree is NonNullable<typeof worktree> =>
      Boolean(worktree)
    ),
    repos: targetRepos
  }
}
