import type { PRSnapshotReply } from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { isRepoOnCatalogHost } from '../../../../shared/execution-host/execution-host'
import { MAX_CACHE_ENTRIES } from '../../../../shared/github/cache/bounded-cache-entries'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import { withOwnerRepos } from '../../../../shared/sidebar-list/feed-facts/workspace-rows'
import { getWorktreeGitHubPRUrl } from '../../../../shared/worktree/github-linked-item-url'
import {
  blockedWslDistroForPath,
  wslDistroForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  hostPRCacheKey,
  recordHostPROutcome,
  type HostPRCacheStore,
  type HostPRReadRequest
} from './host-pr-cache-recording'
import {
  readHostPRForBackfill,
  type HostPRBackfillRuntime,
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
}

export type HostPRCache = {
  record: HostPROutcomeRecorder
  backfill(options?: HostPRCacheBackfillOptions): Promise<void>
}

type BackfillTarget = {
  attemptKey: string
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
const HOST_PR_BACKFILL_WAIT_BUDGET_MS = 10_000
// Unawaited runs (worktree.ps) are throttled so a polling client adds no per-call work.
const HOST_PR_BACKFILL_UNAWAITED_MIN_GAP_MS = 30_000

const linkedPRAttemptKey = (cacheKey: string, linkedPR: number): string =>
  `${cacheKey}\0${linkedPR}`

function noteBoundedTime(map: Map<string, number>, key: string, at: number): void {
  map.delete(key)
  map.set(key, at)
  if (map.size > MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
}

export function createHostPRCache(deps: {
  store: HostPRCacheStore
  listWorktrees: () => Promise<{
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

  const selectTargets = async (
    worktreeIds: ReadonlySet<string> | null
  ): Promise<{ targets: BackfillTarget[]; pending: Promise<void>[] }> => {
    const { worktrees, repos } = await deps.listWorktrees()
    const cache = deps.store.getGitHubCache().pr
    const at = now()
    for (const times of [attemptedAt, checkedAt]) {
      for (const [key, time] of times) {
        if (at - time >= HOST_PR_BACKFILL_TTL_MS) {
          times.delete(key)
        }
      }
    }
    const targets: BackfillTarget[] = []
    const pending: Promise<void>[] = []
    const seen = new Set<string>()
    const blockedWslByRepoPath = new Map<string, boolean>()
    for (const { worktree, repo } of withOwnerRepos(worktrees, repos)) {
      if (targets.length >= HOST_PR_BACKFILL_MAX_PER_RUN) {
        break
      }
      const linkedPR = worktree.linkedPR
      if (
        !repo ||
        isFolderRepo(repo) ||
        !isRepoOnCatalogHost(repo) ||
        worktree.isMainWorktree ||
        worktree.isBare === true ||
        typeof linkedPR !== 'number' ||
        !Number.isSafeInteger(linkedPR) ||
        linkedPR <= 0 ||
        (worktreeIds && !worktreeIds.has(worktree.id))
      ) {
        continue
      }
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
      const entry = cache[key]
      // Only a cached answer for THIS linked PR counts as fresh or final; stale null or older PRs still refresh.
      if (
        entry?.data?.number === linkedPR &&
        (entry.data.state === 'merged' || at - entry.fetchedAt < HOST_PR_BACKFILL_TTL_MS)
      ) {
        continue
      }
      if (attemptedAt.has(attemptKey) || checkedAt.has(attemptKey)) {
        continue
      }
      if (wslDistroForPath(repo.path)) {
        let blocked = blockedWslByRepoPath.get(repo.path)
        if (blocked === undefined) {
          blocked = (await blockedWslDistroForPath(repo.path)) !== null
          blockedWslByRepoPath.set(repo.path, blocked)
        }
        if (blocked) {
          continue
        }
      }
      const linkedPRUrl = getWorktreeGitHubPRUrl(worktree, linkedPR)
      targets.push({
        attemptKey,
        repo,
        branch: worktree.branch,
        linkedPR,
        head: worktree.head || null,
        ...(linkedPRUrl ? { linkedPRUrl } : {})
      })
    }
    return { targets, pending }
  }

  const start = (targets: BackfillTarget[], signal?: AbortSignal): Promise<void> => {
    let next = 0
    const worker = async (): Promise<void> => {
      // Cancel stops queued targets; a read already in flight finishes (the shared read takes no signal).
      while (next < targets.length && !signal?.aborted) {
        const target = targets[next++]
        noteBoundedTime(attemptedAt, target.attemptKey, now())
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
        noteBoundedTime(checkedAt, linkedPRAttemptKey(key, request.linkedPRNumber), at)
      }
      if ('kind' in outcome && outcome.kind === 'found') {
        noteBoundedTime(checkedAt, linkedPRAttemptKey(key, outcome.pr.number), at)
      }
    },
    async backfill(options = {}) {
      if (!options.wait) {
        if (now() - lastUnawaitedRunAt < HOST_PR_BACKFILL_UNAWAITED_MIN_GAP_MS) {
          return
        }
        lastUnawaitedRunAt = now()
      }
      try {
        const { targets, pending } = await selectTargets(
          options.worktreeIds ? new Set(options.worktreeIds) : null
        )
        // In-flight reads always finish; an unawaited run has no signal, so up to 16 may finish after the reply.
        const run = Promise.all([start(targets, options.signal), ...pending]).then(() => undefined)
        if (options.wait) {
          await waitBounded(run, options.signal)
        }
      } catch (error) {
        // The caller's own read must go on with whatever the cache holds.
        console.warn('[orcad] PR cache backfill failed', error)
      }
    }
  }
}

function waitBounded(run: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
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

/** orcad only: served PR reads and on-demand backfill fill the cache no renderer writes here. */
export function installHostPRCache(
  store: HostPRCacheStore,
  runtime: HostPRBackfillRuntime & { hostPRCache: HostPRCache | null }
): void {
  runtime.hostPRCache = createHostPRCache({
    store,
    listWorktrees: () => runtime.listHostPRCacheWorktrees(),
    // getRepoPRForBranch records its own outcome through runtime.hostPRCache.
    readPR: (repo, branch, linkedPR, head, signal, linkedPRUrl) =>
      readHostPRForBackfill(runtime, repo, branch, linkedPR, head, signal, linkedPRUrl)
  })
}
