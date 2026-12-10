import { allowAutomaticTrackerReads } from '../../../shared/privacy/privacy-policy'
import type { PrivacyPolicySettings } from '../../../shared/privacy/privacy-policy'
import {
  createHostPRCache,
  readHostPRForBackfill,
  type HostPRBackfillEntryState,
  type HostPRBackfillRuntime,
  type HostPRCache
} from '../../github/pull-requests/refresh/host-pr-cache-backfill'
import {
  hostPRCacheKey,
  type HostPRCacheRepo,
  type HostPRCacheStore
} from '../../github/pull-requests/refresh/host-pr-cache-recording'
import { noteMainRecordedPREntry } from '../../github/pull-requests/refresh/main-recorded-pr-entries'

export type WorkspaceCleanupPRBackfillRuntime = Partial<HostPRBackfillRuntime> & {
  hostPRCache?: HostPRCache | null
}

type OptionalPRCacheStore = Pick<HostPRCacheStore, 'getGitHubCache'> &
  Partial<Pick<HostPRCacheStore, 'setGitHubCache'>>

const desktopBackfills = new WeakMap<
  HostPRCacheStore,
  { runtime: HostPRBackfillRuntime; cache: HostPRCache }
>()

function isWritablePRCacheStore(store: OptionalPRCacheStore): store is HostPRCacheStore {
  return typeof store.setGitHubCache === 'function'
}

function isHostPRBackfillRuntime(
  runtime: WorkspaceCleanupPRBackfillRuntime
): runtime is HostPRBackfillRuntime {
  return (
    typeof runtime.listHostPRCacheWorktrees === 'function' &&
    typeof runtime.getRepoPRForBranch === 'function'
  )
}

export function createWorkspaceCleanupPRBackfill(
  store: HostPRCacheStore,
  runtime: HostPRBackfillRuntime,
  now: () => number = Date.now
): HostPRCache {
  const cache: HostPRCache = createHostPRCache({
    store,
    listWorktrees: (worktreeIds, options) =>
      options
        ? runtime.listHostPRCacheWorktrees(worktreeIds, options)
        : runtime.listHostPRCacheWorktrees(worktreeIds),
    // Desktop's served reads record nothing, so cleanup backfill records its own answers.
    readPR: async (repo, branch, linkedPR, head, signal, linkedPRUrl) => {
      const outcome = await readHostPRForBackfill(
        runtime,
        repo,
        branch,
        linkedPR,
        head,
        signal,
        linkedPRUrl
      )
      const before = store.getGitHubCache()
      cache.record(repo, branch, outcome, { linkedPRNumber: linkedPR, currentHeadOid: head })
      const after = store.getGitHubCache()
      const key = hostPRCacheKey(repo, branch)
      const entry = key ? after.pr[key] : undefined
      if (key && entry && after !== before) {
        noteMainRecordedPREntry(store, key, entry.fetchedAt)
      }
    },
    now
  })
  return cache
}

/** Refreshes stale or missing linked-PR cache entries before a cleanup scan, bounded and shared across desktop and orcad. */
export async function backfillWorkspaceCleanupPRCache(args: {
  store: OptionalPRCacheStore & { getSettings?: () => PrivacyPolicySettings }
  runtime?: WorkspaceCleanupPRBackfillRuntime | null
  worktreeId?: string
  worktreeIds?: readonly string[]
  includeClosedUnlinked?: boolean
  signal?: AbortSignal
}): Promise<void> {
  const { store, runtime, worktreeId, worktreeIds, includeClosedUnlinked, signal } = args
  if (!runtime || !allowAutomaticTrackerReads(store.getSettings?.())) {
    return
  }
  const targetIds = worktreeId ? [worktreeId] : worktreeIds
  const options = {
    wait: true as const,
    signal,
    worktreeIds: targetIds,
    ...(includeClosedUnlinked ? { includeClosedUnlinked: true } : {})
  }
  if (runtime.hostPRCache) {
    await runtime.hostPRCache.backfill(options)
    return
  }
  if (!isWritablePRCacheStore(store) || !isHostPRBackfillRuntime(runtime)) {
    return
  }
  let entry = desktopBackfills.get(store)
  if (!entry || entry.runtime !== runtime) {
    entry = { runtime, cache: createWorkspaceCleanupPRBackfill(store, runtime) }
    desktopBackfills.set(store, entry)
  }
  await entry.cache.backfill(options)
}

/** Timestamp of the last answered backfill read for a PR, even when unchanged state skipped disk write. */
export function readWorkspaceCleanupPRVerifiedAt(args: {
  store: OptionalPRCacheStore
  runtime?: WorkspaceCleanupPRBackfillRuntime | null
  repo: HostPRCacheRepo
  branch: string
  prNumber: number
}): number | undefined {
  const { store, runtime, repo, branch, prNumber } = args
  if (runtime?.hostPRCache?.verifiedAt) {
    return runtime.hostPRCache.verifiedAt(repo, branch, prNumber)
  }
  if (isWritablePRCacheStore(store)) {
    const entry = desktopBackfills.get(store)
    return entry && (!runtime || entry.runtime === runtime)
      ? entry.cache.verifiedAt?.(repo, branch, prNumber)
      : undefined
  }
  return undefined
}

/** Backfill attempt, verification, and in-flight state for a PR, shared with hostPRCache. */
export function readWorkspaceCleanupPRBackfillState(args: {
  store: OptionalPRCacheStore
  runtime?: WorkspaceCleanupPRBackfillRuntime | null
  repo: HostPRCacheRepo
  branch: string
  prNumber: number
}): HostPRBackfillEntryState {
  const { store, runtime, repo, branch, prNumber } = args
  if (runtime?.hostPRCache?.backfillState) {
    return runtime.hostPRCache.backfillState(repo, branch, prNumber)
  }
  if (isWritablePRCacheStore(store)) {
    const entry = desktopBackfills.get(store)
    if (entry && (!runtime || entry.runtime === runtime) && entry.cache.backfillState) {
      return entry.cache.backfillState(repo, branch, prNumber)
    }
  }
  return { verifiedAt: readWorkspaceCleanupPRVerifiedAt(args), inFlight: false }
}
