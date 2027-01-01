import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import {
  MAX_CACHE_ENTRIES,
  withBoundedCacheEntry
} from '#shared/github/cache/bounded-cache-entries'
import type { HostPRCacheStore } from './host-pr-cache-recording'

type GitHubCache = PersistedState['githubCache']

// Per-store desktop answers main wrote itself; renderer whole-cache saves must not clobber them.
const recordedByStore = new WeakMap<HostPRCacheStore, Map<string, number>>()

export function noteMainRecordedPREntry(
  store: HostPRCacheStore,
  key: string,
  fetchedAt: number
): void {
  let recorded = recordedByStore.get(store)
  if (!recorded) {
    recorded = new Map()
    recordedByStore.set(store, recorded)
  }
  recorded.delete(key)
  recorded.set(key, fetchedAt)
  while (recorded.size > MAX_CACHE_ENTRIES) {
    const oldest = recorded.keys().next().value
    if (oldest === undefined) {
      break
    }
    recorded.delete(oldest)
  }
}

/** Keeps main's newer backfilled PR entries when the renderer persists a stale whole-cache snapshot. */
export function keepMainRecordedPREntries(
  store: HostPRCacheStore,
  incoming: GitHubCache,
  current: GitHubCache
): GitHubCache {
  const recorded = recordedByStore.get(store)
  if (!recorded || recorded.size === 0) {
    return incoming
  }
  let pr = incoming.pr
  for (const [key, fetchedAt] of recorded) {
    const ours = current.pr[key]
    const theirs = incoming.pr[key]
    // Retire only when replaced in main or superseded by a strictly newer renderer entry; an echo keeps protection against other stale windows.
    if (ours?.fetchedAt !== fetchedAt || (theirs && theirs.fetchedAt > fetchedAt)) {
      recorded.delete(key)
      continue
    }
    if (theirs !== ours) {
      pr = withBoundedCacheEntry(pr, key, ours)
    }
  }
  return pr === incoming.pr ? incoming : { ...incoming, pr }
}
