import { evictStaleEntries } from '#shared/github/cache/bounded-cache-entries'
import {
  applyGitHubCachePatch,
  diffGitHubCache,
  type GitHubCache,
  type GitHubCacheConflicts
} from '#shared/github/cache/github-cache-patch'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { ChunkedStoreApi } from '../../create-chunked-store'
import type { AppState } from '../../types'

const SAVE_WINDOW_MS = 1000
const MAX_RETRY_MS = 30_000
type CacheStore = Pick<ChunkedStoreApi<AppState>, 'getState' | 'setState' | 'subscribe'> &
  Partial<Pick<ChunkedStoreApi<AppState>, 'subscribeKeys'>>
const persistedStores = new WeakMap<CacheStore, Promise<void>>()

export function persistGitHubCacheChanges(store: CacheStore): Promise<void> {
  let loading = persistedStores.get(store)
  if (!loading) {
    loading = hydrate(store)
    persistedStores.set(store, loading)
  }
  return loading
}

function snapshot(store: CacheStore): GitHubCache {
  const { prCache, issueCache } = store.getState()
  return { pr: prCache, issue: issueCache }
}

async function hydrate(store: CacheStore, delay = SAVE_WINDOW_MS): Promise<void> {
  let loaded: Awaited<ReturnType<typeof window.api.cache.getGitHub>>
  try {
    loaded = await window.api.cache.getGitHub()
  } catch (err) {
    console.error('Failed to load GitHub cache from disk:', err)
    setTimeout(() => void hydrate(store, Math.min(delay * 2, MAX_RETRY_MS)), delay)
    return
  }
  // Reads can finish before hydration. Preserve those results without echoing the disk snapshot.
  const baseline = { pr: loaded?.pr ?? {}, issue: loaded?.issue ?? {} }
  const early = diffGitHubCache({ pr: {}, issue: {} }, snapshot(store))
  if (early) {
    for (const kind of ['pr', 'issue'] as const) {
      for (const [key, change] of Object.entries(early[kind])) {
        if (baseline[kind][key]?.fetchedAt === 0) {
          change.observedAt = 0
        }
      }
    }
  }
  const hydrated = early ? applyGitHubCachePatch(baseline, early) : baseline
  store.setState({
    prCache: evictStaleEntries(hydrated.pr),
    issueCache: evictStaleEntries(hydrated.issue)
  })
  watch(store, baseline, loaded?.supportsPatches === true)
}

function reconcileEntries<T>(
  sent: Record<string, T>,
  live: Record<string, T>,
  conflicts: Record<string, T | null>
): [Record<string, T>, Record<string, T>] {
  let baseline = sent
  let current = live
  for (const [key, value] of Object.entries(conflicts)) {
    // Never rebase an intervening refresh on an invalidation it hasn't observed.
    if (live[key] !== sent[key]) {
      continue
    }
    if (baseline === sent) {
      baseline = { ...sent }
      current = live === sent ? baseline : { ...live }
    }
    if (value) {
      baseline[key] = value
      current[key] = value
    } else {
      delete baseline[key]
      delete current[key]
    }
  }
  return [baseline, current]
}

function reconcile(
  store: CacheStore,
  sent: GitHubCache,
  conflicts: GitHubCacheConflicts
): GitHubCache {
  const live = snapshot(store)
  const [pr, prCache] = reconcileEntries(sent.pr, live.pr, conflicts.pr)
  const [issue, issueCache] = reconcileEntries(sent.issue, live.issue, conflicts.issue)
  if (prCache !== live.pr || issueCache !== live.issue) {
    store.setState({ prCache, issueCache })
  }
  return { pr, issue }
}

function watch(store: CacheStore, previous: GitHubCache, supportsPatches: boolean): void {
  // Keep the fixed window occupied through the IPC reply. A failed write never advances the baseline.
  let pending = false
  function schedule(): void {
    if (pending) {
      return
    }
    const { prCache, issueCache } = store.getState()
    if (prCache !== previous.pr || issueCache !== previous.issue) {
      pending = true
      setTimeout(() => void save(), SAVE_WINDOW_MS)
    }
  }
  async function save(
    delay = 0,
    batch = { next: snapshot(store), writeId: createNonSecureContextUuid() }
  ): Promise<void> {
    const { next, writeId } = batch
    let conflicts: GitHubCacheConflicts | void = undefined
    try {
      const patch = diffGitHubCache(previous, next)
      if (patch) {
        conflicts = await window.api.cache.setGitHub(
          supportsPatches ? { patch, writeId } : { cache: next }
        )
      }
    } catch (err) {
      console.error('Failed to save GitHub cache:', err)
      const retry = delay ? Math.min(delay * 2, MAX_RETRY_MS) : SAVE_WINDOW_MS
      // Quota failures leave localStorage unchanged. Retry with a potentially smaller snapshot.
      const quotaExceeded = err instanceof Error && err.name === 'QuotaExceededError'
      setTimeout(() => void save(retry, quotaExceeded ? undefined : batch), retry)
      return
    }
    previous = conflicts ? reconcile(store, next, conflicts) : next
    pending = false
    schedule()
  }
  if (store.subscribeKeys) {
    store.subscribeKeys(['prCache', 'issueCache'], schedule)
  } else {
    store.subscribe(schedule)
  }
  schedule()
}
