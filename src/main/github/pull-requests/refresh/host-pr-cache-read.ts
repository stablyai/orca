import type { PRInfo } from '../../../../shared/github/pull-requests/pull-request-types'
import type { PRSnapshotReply } from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { isRepoOnCatalogHost } from '../../../../shared/execution-host/execution-host'
import { MAX_CACHE_ENTRIES } from '../../../../shared/github/cache/bounded-cache-entries'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  readWorkspaceReviewPR,
  type PRCacheView
} from '../../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import type { Worktree } from '../../../../shared/worktree/types'

export const HOST_PR_BACKFILL_WAIT_BUDGET_MS = 10_000

/** The worktree fields the backfill reads; ResolvedWorktree rows satisfy it. */
export type HostPRBackfillWorktree = Pick<
  Worktree,
  'id' | 'repoId' | 'hostId' | 'branch' | 'head' | 'linkedPR' | 'isMainWorktree'
> &
  Partial<Pick<Worktree, 'isBare' | 'linkedWorkItem' | 'linkedItems' | 'suppressedGitHubPR'>>

export function eligibleHostPRBackfillNumber(
  worktree: HostPRBackfillWorktree,
  repo: Repo | undefined,
  worktreeIds: ReadonlySet<string> | null,
  prCache?: PRCacheView<PRInfo>
): number | null {
  if (
    repo === undefined ||
    isFolderRepo(repo) ||
    !isRepoOnCatalogHost(repo) ||
    worktree.isMainWorktree ||
    worktree.isBare === true ||
    (worktreeIds && !worktreeIds.has(worktree.id))
  ) {
    return null
  }
  const linkedPR = worktree.linkedPR
  if (typeof linkedPR === 'number' && Number.isSafeInteger(linkedPR) && linkedPR > 0) {
    return linkedPR
  }
  // Branch-matched cached open/draft PRs (e.g. `gh pr create` with linkedPR: null) must refresh so merged PRs unblock cleanup.
  const cached = prCache ? readWorkspaceReviewPR(worktree, repo, prCache) : null
  if (
    cached &&
    (cached.state === 'open' || cached.state === 'draft') &&
    Number.isSafeInteger(cached.number) &&
    cached.number > 0
  ) {
    return cached.number
  }
  return null
}

/** Local repos with at least one cached open/draft PR so targeted backfill resolves unlinked branches without extra Git spawns elsewhere. */
export function repoIdsWithCachedOpenPR(
  repos: readonly Repo[],
  prCache: PRCacheView<PRInfo>
): ReadonlySet<string> {
  const ownerToRepoIds = new Map<string, string[]>()
  for (const repo of repos) {
    if (isFolderRepo(repo) || !isRepoOnCatalogHost(repo)) {
      continue
    }
    for (const owner of [repo.id, repo.path]) {
      if (!owner) {
        continue
      }
      const list = ownerToRepoIds.get(owner) ?? []
      list.push(repo.id)
      ownerToRepoIds.set(owner, list)
    }
  }
  const result = new Set<string>()
  if (ownerToRepoIds.size === 0) {
    return result
  }
  for (const [key, entry] of Object.entries(prCache)) {
    const state = entry?.data?.state
    if (state !== 'open' && state !== 'draft') {
      continue
    }
    const sep = key.indexOf('::')
    if (sep <= 0) {
      continue
    }
    const ids = ownerToRepoIds.get(key.slice(0, sep))
    if (ids) {
      for (const repoId of ids) {
        result.add(repoId)
      }
    }
  }
  return result
}

export function noteBoundedBackfillTime(map: Map<string, number>, key: string, at: number): void {
  map.delete(key)
  map.set(key, at)
  if (map.size > MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
}

export function waitBoundedBackfill(
  run: Promise<void>,
  signal: AbortSignal | undefined
): Promise<void> {
  if (signal?.aborted) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, HOST_PR_BACKFILL_WAIT_BUDGET_MS)
    timer.unref?.()
    signal?.addEventListener('abort', done, { once: true })
    void run.then(done)
    function done(): void {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
  })
}

/** The hosted PR read a backfill target goes through; it answers with the served outcome. */
export type HostPRBackfillRuntime = {
  listHostPRCacheWorktrees(worktreeIds?: readonly string[]): Promise<{
    worktrees: readonly HostPRBackfillWorktree[]
    repos: readonly Repo[]
  }>
  getRepoPRForBranch(
    repoSelector: string,
    branch: string,
    linkedPRNumber?: number | null,
    fallbackPRNumber?: number | null,
    acceptMergedFallbackPR?: boolean,
    currentHeadOid?: string | null,
    reason?: 'visible',
    userRefresh?: boolean,
    clientKind?: undefined,
    signal?: AbortSignal,
    acceptRevalidationOnly?: boolean,
    selected?: boolean,
    linkedPRUrl?: string
  ): Promise<PRSnapshotReply>
}

// Budgeted background reads share the coordinator's admission, pacing and rate-limit gates.
export function readHostPRForBackfill(
  runtime: HostPRBackfillRuntime,
  repo: Repo,
  branch: string,
  linkedPR: number,
  head: string | null,
  signal?: AbortSignal,
  linkedPRUrl?: string
): Promise<PRSnapshotReply> {
  if (linkedPRUrl) {
    return runtime.getRepoPRForBranch(
      repo.id,
      branch,
      linkedPR,
      null,
      false,
      head,
      'visible',
      undefined,
      undefined,
      signal,
      false,
      false,
      linkedPRUrl
    )
  }
  return runtime.getRepoPRForBranch(
    repo.id,
    branch,
    linkedPR,
    null,
    false,
    head,
    'visible',
    undefined,
    undefined,
    signal
  )
}
