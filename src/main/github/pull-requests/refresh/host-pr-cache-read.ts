import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { buildGitHubRepoUrl } from '#shared/github/repositories/links'
import type { PRSnapshotReply } from '#shared/github/pull-requests/refresh/pull-request-refresh-types'
import { isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import { MAX_CACHE_ENTRIES } from '#shared/github/cache/bounded-cache-entries'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import {
  readWorkspaceReviewPR,
  workspaceReviewCacheKeys,
  type PRCacheView
} from '#shared/sidebar-list/feed-facts/workspace-review-facts'
import {
  getGitHubItemUrlRepository,
  getWorktreeGitHubPRUrl
} from '#shared/worktree/github-linked-item-url'
import type { Worktree } from '#shared/worktree/types'
import {
  blockedWslGitForPath,
  wslGitDistroForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'

export const HOST_PR_BACKFILL_WAIT_BUDGET_MS = 10_000
// Matches the renderer's PR cache TTL: an entry or attempt younger than this is not re-read.
export const HOST_PR_BACKFILL_TTL_MS = 300_000
export const HOST_PR_BACKFILL_MAX_PER_RUN = 16

export type HostPRBackfillEntryState = {
  attemptedAt?: number
  verifiedAt?: number
  inFlight: boolean
}

export function linkedPRAttemptKey(cacheKey: string, linkedPR: number | null): string {
  return `${cacheKey}\0${linkedPR}`
}

export function isHostPRBackfillEntryFreshOrFinal(
  entry: { data: { number: number; state: string } | null; fetchedAt: number } | undefined,
  linkedPR: number | null,
  state: Pick<HostPRBackfillEntryState, 'attemptedAt' | 'verifiedAt'>,
  at: number
): boolean {
  return (
    (entry?.data?.number === linkedPR &&
      (entry.data.state === 'merged' || at - entry.fetchedAt < HOST_PR_BACKFILL_TTL_MS)) ||
    (state.attemptedAt !== undefined && at - state.attemptedAt < HOST_PR_BACKFILL_TTL_MS) ||
    (state.verifiedAt !== undefined && at - state.verifiedAt < HOST_PR_BACKFILL_TTL_MS)
  )
}

export function hostPRBackfillSortAt(
  entry: { data: { number: number } | null; fetchedAt: number } | undefined,
  linkedPR: number | null,
  state: Pick<HostPRBackfillEntryState, 'attemptedAt' | 'verifiedAt'>
): number {
  const fetchedAt =
    entry?.data?.number === linkedPR && Number.isFinite(entry.fetchedAt)
      ? entry.fetchedAt
      : -Infinity
  return Math.max(fetchedAt, state.attemptedAt ?? -Infinity, state.verifiedAt ?? -Infinity)
}

/** Picks up to `maxCount` oldest backfill targets while skipping stopped WSL distros before counting slots. */
export function takeBoundedUnblockedBackfillTargets<T extends { repo: Pick<Repo, 'path'> }>(
  candidates: readonly { sortAt: number; target: T }[],
  maxCount: number,
  signal?: AbortSignal
): T[] | Promise<T[]> {
  const sorted = [...candidates].sort((a, b) =>
    a.sortAt === b.sortAt ? 0 : a.sortAt < b.sortAt ? -1 : 1
  )
  const selected: T[] = []
  for (let i = 0; i < sorted.length && selected.length < maxCount && !signal?.aborted; i += 1) {
    const { target } = sorted[i]!
    if (wslGitDistroForPath(target.repo.path)) {
      return finishBoundedUnblockedBackfillTargets(sorted, i, selected, maxCount, signal)
    }
    selected.push(target)
  }
  return selected
}

async function finishBoundedUnblockedBackfillTargets<T extends { repo: Pick<Repo, 'path'> }>(
  sorted: readonly { sortAt: number; target: T }[],
  startIndex: number,
  selected: T[],
  maxCount: number,
  signal?: AbortSignal
): Promise<T[]> {
  const blockedWslByRepoPath = new Map<string, boolean>()
  for (
    let i = startIndex;
    i < sorted.length && selected.length < maxCount && !signal?.aborted;
    i += 1
  ) {
    const { target } = sorted[i]!
    if (wslGitDistroForPath(target.repo.path)) {
      const blocked =
        blockedWslByRepoPath.get(target.repo.path) ??
        (await blockedWslGitForPath(target.repo.path)) !== null
      blockedWslByRepoPath.set(target.repo.path, blocked)
      if (blocked) {
        continue
      }
    }
    selected.push(target)
  }
  return selected
}

/** The worktree fields the backfill reads; ResolvedWorktree rows satisfy it. */
export type HostPRBackfillWorktree = Pick<
  Worktree,
  'id' | 'repoId' | 'hostId' | 'branch' | 'head' | 'linkedPR' | 'isMainWorktree'
> &
  Partial<Pick<Worktree, 'isBare' | 'linkedWorkItem' | 'linkedItems' | 'suppressedGitHubPR'>>

export type EligibleHostPRBackfillTarget = {
  linkedPR: number | null
  linkedPRUrl?: string
}

export function cachedGitHubPRUrl(
  pr: Pick<PRInfo, 'number' | 'url' | 'prRepo'>
): string | undefined {
  if (!Number.isSafeInteger(pr.number) || pr.number <= 0) {
    return undefined
  }
  const repo = getGitHubItemUrlRepository(pr.url, 'pr', pr.number) ?? pr.prRepo
  const repoUrl = buildGitHubRepoUrl(repo)
  return repoUrl ? `${repoUrl}/pull/${pr.number}` : undefined
}

export type HostPRBackfillTargetOptions = {
  /** Also refresh unlinked cached closed PRs with a pinned repository URL (cleanup closed-PR TTL verification). */
  includeClosedUnlinked?: boolean
  discoverBranches?: ReadonlyMap<string, string>
}

export function canDiscoverPRFromCache(
  worktree: Pick<Worktree, 'branch'>,
  repo: Repo,
  prCache: PersistedState['githubCache']['pr'],
  at: number
): boolean {
  return workspaceReviewCacheKeys(worktree, repo).every((key) => {
    const entry = prCache[key]
    return !entry || (entry.data === null && at - entry.fetchedAt >= HOST_PR_BACKFILL_TTL_MS)
  })
}

export function eligibleHostPRBackfillTarget(
  worktree: HostPRBackfillWorktree,
  repo: Repo | undefined,
  worktreeIds: ReadonlySet<string> | null,
  prCache: PersistedState['githubCache']['pr'],
  options: HostPRBackfillTargetOptions | undefined,
  at: number
): EligibleHostPRBackfillTarget | null {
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
    const linkedPRUrl = getWorktreeGitHubPRUrl(worktree, linkedPR)
    return linkedPRUrl ? { linkedPR, linkedPRUrl } : { linkedPR }
  }
  if (
    options?.discoverBranches?.get(worktree.id) === worktree.branch &&
    worktree.branch.startsWith('refs/heads/') &&
    !worktree.suppressedGitHubPR &&
    canDiscoverPRFromCache(worktree, repo, prCache, at)
  ) {
    return { linkedPR: null }
  }
  // Unlinked cached PRs must pin their saved repository URL so forks never match an unrelated PR number.
  const cached = readWorkspaceReviewPR(worktree, repo, prCache)
  const refreshable =
    cached !== null &&
    (cached.state === 'open' ||
      cached.state === 'draft' ||
      (options?.includeClosedUnlinked === true && cached.state === 'closed'))
  if (refreshable) {
    const linkedPRUrl = cachedGitHubPRUrl(cached)
    if (linkedPRUrl) {
      return { linkedPR: cached.number, linkedPRUrl }
    }
  }
  return null
}

/** Local repos with at least one cached refreshable PR so targeted backfill resolves unlinked branches without extra Git spawns elsewhere. */
export function repoIdsWithCachedOpenPR(
  repos: readonly Repo[],
  prCache: PRCacheView<PRInfo>,
  options?: { includeClosed?: boolean }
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
    const pr = entry?.data
    const refreshable =
      pr !== null &&
      pr !== undefined &&
      (pr.state === 'open' ||
        pr.state === 'draft' ||
        (options?.includeClosed === true && pr.state === 'closed'))
    if (!refreshable || !cachedGitHubPRUrl(pr)) {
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
  parts: {
    commands: {
      listHostPRCacheWorktrees(
        worktreeIds?: readonly string[],
        options?: HostPRBackfillTargetOptions
      ): Promise<{
        worktrees: readonly HostPRBackfillWorktree[]
        repos: readonly Repo[]
      }>
    }
  }
  getRepoSlug(repoSelector: string): Promise<NonNullable<PRInfo['prRepo']> | null>
  getRepoPRForBranch(request: {
    repoSelector: string
    branch: string
    linkedPRNumber: number | null
    recordOutcome?: boolean
    fallbackPRNumber: null
    acceptMergedFallbackPR: false
    currentHeadOid: string | null
    reason: 'visible'
    signal?: AbortSignal
    linkedPRUrl?: string
  }): Promise<PRSnapshotReply>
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
  return runtime.getRepoPRForBranch({
    repoSelector: repo.id,
    branch,
    linkedPRNumber: linkedPR,
    fallbackPRNumber: null,
    acceptMergedFallbackPR: false,
    currentHeadOid: head,
    reason: 'visible',
    signal,
    linkedPRUrl
  })
}
