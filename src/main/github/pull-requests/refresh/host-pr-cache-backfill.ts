import type { PRSnapshotReply } from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { withOwnerRepos } from '../../../../shared/sidebar-list/feed-facts/workspace-rows'
import {
  blockedWslDistroForPath,
  wslDistroForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  hostPRCacheKey,
  recordHostPROutcome,
  type HostPRCacheRepo,
  type HostPRCacheStore,
  type HostPRReadRequest
} from './host-pr-cache-recording'
import {
  eligibleHostPRBackfillTarget,
  noteBoundedBackfillTime,
  readHostPRForBackfill,
  waitBoundedBackfill,
  type HostPRBackfillRuntime,
  type HostPRBackfillTargetOptions,
  type HostPRBackfillWorktree
} from './host-pr-cache-read'

export type { HostPRBackfillRuntime, HostPRBackfillWorktree }
export { readHostPRForBackfill }

export type HostPROutcomeRecorder = (
  repo: Repo,
  branch: string,
  outcome: PRSnapshotReply,
  request?: HostPRReadRequest
) => void

export type HostPRCacheBackfillOptions = {
  /** Wait (bounded) so the caller's own read sees the answers; otherwise run behind the reply. */
  wait?: boolean
  signal?: AbortSignal
  worktreeIds?: readonly string[]
  /** Also refresh unlinked cached closed PRs with pinned repository URLs (for cleanup closed-PR TTL checks). */
  includeClosedUnlinked?: boolean
}

export type HostPRCache = {
  record: HostPROutcomeRecorder
  backfill(options?: HostPRCacheBackfillOptions): Promise<void>
  /** Timestamp of the last answered GitHub read confirming this PR, even when unchanged on disk. */
  verifiedAt?(repo: HostPRCacheRepo, branch: string, prNumber: number): number | undefined
}

type BackfillTarget = {
  attemptKey: string
  cacheKey: string
  repo: Repo
  branch: string
  linkedPR: number
  head: string | null
  linkedPRUrl?: string
}

// Matches the renderer's PR cache TTL: an entry or attempt younger than this is not re-read.
export const HOST_PR_BACKFILL_TTL_MS = 300_000
const HOST_PR_BACKFILL_MAX_PER_RUN = 16
const HOST_PR_BACKFILL_CONCURRENCY = 2
// Unawaited runs (worktree.ps) are throttled so a polling client adds no per-call work.
const HOST_PR_BACKFILL_UNAWAITED_MIN_GAP_MS = 30_000

const linkedPRAttemptKey = (cacheKey: string, linkedPR: number): string =>
  `${cacheKey}\0${linkedPR}`

export function createHostPRCache(deps: {
  store: HostPRCacheStore
  listWorktrees: (
    worktreeIds?: readonly string[],
    options?: HostPRBackfillTargetOptions
  ) => Promise<{
    worktrees: readonly HostPRBackfillWorktree[]
    repos: readonly Repo[]
  }>
  readPR: (
    repo: Repo,
    branch: string,
    linkedPR: number,
    head: string | null,
    signal?: AbortSignal,
    linkedPRUrl?: string
  ) => Promise<unknown>
  now?: () => number
}): HostPRCache {
  const now = deps.now ?? Date.now
  const attemptedAt = new Map<string, number>()
  // Last answered read per (branchKey, linkedPR); an unchanged answer doesn't rewrite fetchedAt.
  const checkedAt = new Map<string, number>()
  const inFlight = new Map<string, Promise<void>>()
  let lastUnawaitedRunAt = -Infinity

  const isFreshOrFinal = (cacheKey: string, attemptKey: string, linkedPR: number, at: number) => {
    const entry = deps.store.getGitHubCache().pr[cacheKey]
    // Only a cached answer for THIS linked PR counts as fresh or final; stale null or older PRs still refresh.
    if (
      entry?.data?.number === linkedPR &&
      (entry.data.state === 'merged' || at - entry.fetchedAt < HOST_PR_BACKFILL_TTL_MS)
    ) {
      return true
    }
    const attempted = attemptedAt.get(attemptKey)
    if (attempted !== undefined && at - attempted < HOST_PR_BACKFILL_TTL_MS) {
      return true
    }
    const checked = checkedAt.get(attemptKey)
    return checked !== undefined && at - checked < HOST_PR_BACKFILL_TTL_MS
  }

  const selectTargets = async (
    requestedWorktreeIds: readonly string[] | undefined,
    signal: AbortSignal | undefined,
    includeClosedUnlinked: boolean
  ): Promise<{ targets: BackfillTarget[]; pending: Promise<void>[] }> => {
    const targetOptions = includeClosedUnlinked ? { includeClosedUnlinked: true } : undefined
    const { worktrees, repos } = targetOptions
      ? await deps.listWorktrees(requestedWorktreeIds, targetOptions)
      : await deps.listWorktrees(requestedWorktreeIds)
    if (signal?.aborted) {
      return { targets: [], pending: [] }
    }
    const worktreeIds = requestedWorktreeIds ? new Set(requestedWorktreeIds) : null
    const at = now()
    const prCache = deps.store.getGitHubCache().pr
    const candidates: { sortAt: number; target: BackfillTarget }[] = []
    const pending: Promise<void>[] = []
    const seen = new Set<string>()
    for (const { worktree, repo } of withOwnerRepos(worktrees, repos)) {
      if (signal?.aborted) {
        break
      }
      const eligible = eligibleHostPRBackfillTarget(
        worktree,
        repo,
        worktreeIds,
        prCache,
        targetOptions
      )
      if (!repo || eligible === null) {
        continue
      }
      const { linkedPR, linkedPRUrl } = eligible
      const key = hostPRCacheKey(repo, worktree.branch)
      if (!key) {
        continue
      }
      const attemptKey = linkedPRAttemptKey(key, linkedPR)
      if (seen.has(attemptKey)) {
        continue
      }
      seen.add(attemptKey)
      const running = inFlight.get(attemptKey)
      if (running) {
        pending.push(running)
        continue
      }
      if (isFreshOrFinal(key, attemptKey, linkedPR, at)) {
        continue
      }
      const entry = prCache[key]
      const fetchedAt =
        entry?.data?.number === linkedPR && Number.isFinite(entry.fetchedAt)
          ? entry.fetchedAt
          : -Infinity
      // Keep expired attempt/check timestamps in the bounded maps so >16 open PRs rotate oldest-first across passes.
      const sortAt = Math.max(
        fetchedAt,
        attemptedAt.get(attemptKey) ?? -Infinity,
        checkedAt.get(attemptKey) ?? -Infinity
      )
      candidates.push({
        sortAt,
        target: {
          attemptKey,
          cacheKey: key,
          repo,
          branch: worktree.branch,
          linkedPR,
          head: worktree.head || null,
          ...(linkedPRUrl ? { linkedPRUrl } : {})
        }
      })
    }
    candidates.sort((a, b) => (a.sortAt === b.sortAt ? 0 : a.sortAt < b.sortAt ? -1 : 1))
    const targets: BackfillTarget[] = []
    const blockedWslByRepoPath = new Map<string, boolean>()
    for (const { target } of candidates) {
      if (targets.length >= HOST_PR_BACKFILL_MAX_PER_RUN || signal?.aborted) {
        break
      }
      if (wslDistroForPath(target.repo.path)) {
        let blocked = blockedWslByRepoPath.get(target.repo.path)
        if (blocked === undefined) {
          blocked = (await blockedWslDistroForPath(target.repo.path)) !== null
          blockedWslByRepoPath.set(target.repo.path, blocked)
        }
        if (blocked) {
          continue
        }
      }
      targets.push(target)
    }
    return { targets, pending }
  }

  const start = (targets: BackfillTarget[], signal?: AbortSignal): Promise<void> => {
    let next = 0
    const worker = async (): Promise<void> => {
      // Cancel stops queued targets; a read already in flight finishes (the shared read takes no signal).
      while (next < targets.length && !signal?.aborted) {
        const target = targets[next++]
        // Recheck admission on dequeue so overlapping broad/targeted runs never duplicate a queued key.
        const running = inFlight.get(target.attemptKey)
        if (running) {
          await running
          continue
        }
        const at = now()
        if (isFreshOrFinal(target.cacheKey, target.attemptKey, target.linkedPR, at)) {
          continue
        }
        noteBoundedBackfillTime(attemptedAt, target.attemptKey, at)
        // The read's reply is recorded through `record`; a failure just waits out the TTL.
        const read = deps
          .readPR(
            target.repo,
            target.branch,
            target.linkedPR,
            target.head,
            signal,
            ...(target.linkedPRUrl ? ([target.linkedPRUrl] as const) : [])
          )
          .then(
            () => undefined,
            () => undefined
          )
          .finally(() => inFlight.delete(target.attemptKey))
        inFlight.set(target.attemptKey, read)
        await read
      }
    }
    const workers = Math.min(HOST_PR_BACKFILL_CONCURRENCY, targets.length)
    return Promise.all(Array.from({ length: workers }, worker)).then(() => undefined)
  }

  return {
    record: (repo, branch, outcome, request) => {
      const key = recordHostPROutcome(deps.store, repo, branch, outcome, request)
      if (!key) {
        return
      }
      const at = now()
      if (typeof request?.linkedPRNumber === 'number' && request.linkedPRNumber > 0) {
        noteBoundedBackfillTime(checkedAt, linkedPRAttemptKey(key, request.linkedPRNumber), at)
      }
      if ('kind' in outcome && outcome.kind === 'found') {
        noteBoundedBackfillTime(checkedAt, linkedPRAttemptKey(key, outcome.pr.number), at)
      }
    },
    verifiedAt: (repo, branch, prNumber) => {
      const key = hostPRCacheKey(repo, branch)
      return key ? checkedAt.get(linkedPRAttemptKey(key, prNumber)) : undefined
    },
    async backfill(options = {}) {
      if (options.signal?.aborted) {
        return
      }
      if (!options.wait) {
        if (now() - lastUnawaitedRunAt < HOST_PR_BACKFILL_UNAWAITED_MIN_GAP_MS) {
          return
        }
        lastUnawaitedRunAt = now()
      }
      const run = (async () => {
        try {
          const { targets, pending } = await selectTargets(
            options.worktreeIds,
            options.signal,
            options.includeClosedUnlinked === true
          )
          if (options.signal?.aborted) {
            return
          }
          // In-flight reads always finish; an unawaited run has no signal, so up to 16 may finish after the reply.
          await Promise.all([start(targets, options.signal), ...pending])
        } catch (error) {
          // The caller's own read must go on with whatever the cache holds.
          console.warn('[orcad] PR cache backfill failed', error)
        }
      })()
      if (options.wait) {
        await waitBoundedBackfill(run, options.signal)
      }
    }
  }
}

/** orcad only: served PR reads and on-demand backfill fill the cache no renderer writes here. */
export function installHostPRCache(
  store: HostPRCacheStore,
  runtime: HostPRBackfillRuntime & { hostPRCache: HostPRCache | null }
): void {
  runtime.hostPRCache = createHostPRCache({
    store,
    listWorktrees: (worktreeIds, options) =>
      options
        ? runtime.listHostPRCacheWorktrees(worktreeIds, options)
        : runtime.listHostPRCacheWorktrees(worktreeIds),
    // getRepoPRForBranch records its own outcome through runtime.hostPRCache.
    readPR: (repo, branch, linkedPR, head, signal, linkedPRUrl) =>
      readHostPRForBackfill(runtime, repo, branch, linkedPR, head, signal, linkedPRUrl)
  })
}
