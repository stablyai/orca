import {
  createHostPRCache,
  readHostPRForBackfill,
  type HostPRBackfillRuntime,
  type HostPRCache
} from '../../github/pull-requests/refresh/host-pr-cache-backfill'
import {
  hostPRCacheKey,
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
    listWorktrees: (worktreeIds) => runtime.listHostPRCacheWorktrees(worktreeIds),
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
  store: OptionalPRCacheStore
  runtime?: WorkspaceCleanupPRBackfillRuntime | null
  worktreeId?: string
  worktreeIds?: readonly string[]
  signal?: AbortSignal
}): Promise<void> {
  const { store, runtime, worktreeId, worktreeIds, signal } = args
  if (!runtime) {
    return
  }
  const targetIds = worktreeId ? [worktreeId] : worktreeIds
  if (runtime.hostPRCache) {
    await runtime.hostPRCache.backfill({ wait: true, signal, worktreeIds: targetIds })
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
  await entry.cache.backfill({ wait: true, signal, worktreeIds: targetIds })
}
