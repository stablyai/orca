import type { PRSnapshotReply } from '#shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { Repo } from '#shared/repository/repo-types'
import { withOwnerRepos } from '#shared/sidebar-list/feed-facts/workspace-rows'
import {
  hostPRCacheKey,
  recordHostPROutcome,
  type HostPRCacheRepo,
  type HostPRCacheStore,
  type HostPRReadRequest
} from './host-pr-cache-recording'
import {
  HOST_PR_BACKFILL_MAX_PER_RUN,
  HOST_PR_BACKFILL_TTL_MS,
  eligibleHostPRBackfillTarget,
  hostPRBackfillSortAt,
  isHostPRBackfillEntryFreshOrFinal,
  linkedPRAttemptKey,
  noteBoundedBackfillTime,
  readHostPRForBackfill,
  takeBoundedUnblockedBackfillTargets,
  waitBoundedBackfill,
  type HostPRBackfillEntryState,
  type HostPRBackfillRuntime,
  type HostPRBackfillTargetOptions,
  type HostPRBackfillWorktree
} from './host-pr-cache-read'

export type { HostPRBackfillEntryState, HostPRBackfillRuntime }
export { HOST_PR_BACKFILL_TTL_MS, readHostPRForBackfill }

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
  discovery?: {
    branches: ReadonlyMap<string, string>
    read: (repo: Repo, branch: string, head: string, signal?: AbortSignal) => Promise<void>
  }
}

export type HostPRCache = {
  record: HostPROutcomeRecorder
  backfill(options?: HostPRCacheBackfillOptions): Promise<void>
  /** Timestamp of the last answered GitHub read confirming this PR, even when unchanged on disk. */
  verifiedAt?(repo: HostPRCacheRepo, branch: string, prNumber: number): number | undefined
  /** Backfill attempt, verification, and in-flight state for pre-filtering before catalog resolution. */
  backfillState?(
    repo: HostPRCacheRepo,
    branch: string,
    prNumber: number | null
  ): HostPRBackfillEntryState
}

type BackfillTarget = {
  attemptKey: string
  cacheKey: string
  repo: Repo
  branch: string
  linkedPR: number | null
  head: string | null
  linkedPRUrl?: string
}

const HOST_PR_BACKFILL_CONCURRENCY = 2
// Unawaited runs (worktree.ps) are throttled so a polling client adds no per-call work.
const HOST_PR_BACKFILL_UNAWAITED_MIN_GAP_MS = 30_000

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

  const isFreshOrFinal = (
    cacheKey: string,
    attemptKey: string,
    linkedPR: number | null,
    at: number
  ) =>
    isHostPRBackfillEntryFreshOrFinal(
      deps.store.getGitHubCache().pr[cacheKey],
      linkedPR,
      { attemptedAt: attemptedAt.get(attemptKey), verifiedAt: checkedAt.get(attemptKey) },
      at
    )

  const selectTargets = async (
    requestedWorktreeIds: readonly string[] | undefined,
    signal: AbortSignal | undefined,
    targetOptions: HostPRBackfillTargetOptions | undefined
  ): Promise<{ targets: BackfillTarget[]; pending: Promise<void>[] }> => {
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
        targetOptions,
        at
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
      // Keep expired attempt/check timestamps in the bounded maps so >16 open PRs rotate oldest-first across passes.
      const sortAt = hostPRBackfillSortAt(prCache[key], linkedPR, {
        attemptedAt: attemptedAt.get(attemptKey),
        verifiedAt: checkedAt.get(attemptKey)
      })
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
    const selected = takeBoundedUnblockedBackfillTargets(
      candidates,
      HOST_PR_BACKFILL_MAX_PER_RUN,
      signal
    )
    const targets = selected instanceof Promise ? await selected : selected
    return { targets, pending }
  }

  const start = (
    targets: BackfillTarget[],
    { signal, discovery }: HostPRCacheBackfillOptions
  ): Promise<void> => {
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
        // Both numbered and cold branch reads wait out the TTL on failure.
        const read = (
          target.linkedPR === null
            ? (discovery?.read(target.repo, target.branch, target.head ?? '', signal) ??
              Promise.resolve())
            : deps.readPR(
                target.repo,
                target.branch,
                target.linkedPR,
                target.head,
                signal,
                ...(target.linkedPRUrl ? ([target.linkedPRUrl] as const) : [])
              )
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
    backfillState: (repo, branch, prNumber) => {
      const key = hostPRCacheKey(repo, branch)
      if (!key) {
        return { inFlight: false }
      }
      const attemptKey = linkedPRAttemptKey(key, prNumber)
      return {
        attemptedAt: attemptedAt.get(attemptKey),
        verifiedAt: checkedAt.get(attemptKey),
        inFlight: inFlight.has(attemptKey)
      }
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
            options.includeClosedUnlinked || options.discovery?.branches
              ? {
                  includeClosedUnlinked: options.includeClosedUnlinked,
                  discoverBranches: options.discovery?.branches
                }
              : undefined
          )
          if (options.signal?.aborted) {
            return
          }
          // In-flight reads always finish; an unawaited run has no signal, so up to 16 may finish after the reply.
          await Promise.all([start(targets, options), ...pending])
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

/** The runtime as the keeper of this host's own PR cache, null where a window fills it instead. */
export type HostPRCacheRuntime = { parts: { commands: { hostPRCache: HostPRCache | null } } }

/** orcad only: served PR reads and on-demand backfill fill the cache no renderer writes here. */
export function installHostPRCache(
  store: HostPRCacheStore,
  runtime: HostPRBackfillRuntime & HostPRCacheRuntime
): void {
  const { commands } = runtime.parts
  commands.hostPRCache = createHostPRCache({
    store,
    listWorktrees: (worktreeIds, options) =>
      options
        ? commands.listHostPRCacheWorktrees(worktreeIds, options)
        : commands.listHostPRCacheWorktrees(worktreeIds),
    // getRepoPRForBranch records its own outcome through commands.hostPRCache.
    readPR: (repo, branch, linkedPR, head, signal, linkedPRUrl) =>
      readHostPRForBackfill(runtime, repo, branch, linkedPR, head, signal, linkedPRUrl)
  })
}
