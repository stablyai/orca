import { isDeepStrictEqual } from 'node:util'
import { evictStaleEntries } from '#shared/github/cache/bounded-cache-entries'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'

type GitHubCache = PersistedState['githubCache']

/** Per store, the last cache snapshot each window was given or saved; the delta against it is what that window changed. */
const windowSnapshots = new WeakMap<object, Map<number, GitHubCache>>()
const MAX_REMEMBERED_WINDOWS = 16

function mergeSection<T extends { fetchedAt: number }>(
  current: Record<string, T>,
  previous: Record<string, T> | undefined,
  incoming: Record<string, T>
): Record<string, T> {
  let next: Record<string, T> | null = null
  const writable = (): Record<string, T> => (next ??= { ...current })

  for (const [key, entry] of Object.entries(incoming)) {
    const before = previous?.[key]
    // An unchanged copy must not roll back a newer write from another window or resurrect a removed entry.
    if (before && isDeepStrictEqual(before, entry)) {
      continue
    }
    const known = current[key]
    // A lower fetchedAt loses only to another window's write; this window may reset its own entry to 0.
    if (
      known &&
      known.fetchedAt > entry.fetchedAt &&
      !(before && isDeepStrictEqual(known, before))
    ) {
      continue
    }
    if (known && isDeepStrictEqual(known, entry)) {
      continue
    }
    writable()[key] = entry
  }

  for (const [key, before] of Object.entries(previous ?? {})) {
    if (Object.hasOwn(incoming, key)) {
      continue
    }
    const known = current[key]
    // Another window already changed this entry, or it is gone; this window's older view has nothing to remove.
    if (!known || !isDeepStrictEqual(known, before)) {
      continue
    }
    delete writable()[key]
  }
  return next ?? current
}

function mergeCache(
  current: GitHubCache,
  previous: GitHubCache | undefined,
  incoming: GitHubCache
): GitHubCache {
  const pr = evictStaleEntries(mergeSection(current.pr, previous?.pr, incoming.pr))
  const issue = evictStaleEntries(mergeSection(current.issue, previous?.issue, incoming.issue))
  return pr === current.pr && issue === current.issue ? current : { pr, issue }
}

/** Base snapshot of a window: what `cache:getGitHub` handed it, or its previous save. */
export function recordRendererGitHubCacheSnapshot(
  store: object,
  windowId: number | undefined,
  cache: GitHubCache
): void {
  if (windowId === undefined) {
    return
  }
  let snapshots = windowSnapshots.get(store)
  if (!snapshots) {
    snapshots = new Map()
    windowSnapshots.set(store, snapshots)
  }
  snapshots.delete(windowId)
  snapshots.set(windowId, cache)
  while (snapshots.size > MAX_REMEMBERED_WINDOWS) {
    const oldest = snapshots.keys().next().value
    if (oldest === undefined) {
      break
    }
    snapshots.delete(oldest)
  }
}

/**
 * Merges one window's whole-cache save into the cache main shares with every window. The window
 * sends a complete snapshot, so only entries it changed since its base snapshot are applied;
 * entries other windows refreshed, added or removed in the meantime stay as main has them.
 * Without a base snapshot (an unexpected caller) only newer entries are upserted, never removed.
 */
export function mergeRendererGitHubCacheSave(
  store: object,
  windowId: number | undefined,
  current: GitHubCache,
  incoming: GitHubCache
): GitHubCache {
  const previous = windowId === undefined ? undefined : windowSnapshots.get(store)?.get(windowId)
  const merged = mergeCache(current, previous, incoming)
  recordRendererGitHubCacheSnapshot(store, windowId, incoming)
  return merged
}
