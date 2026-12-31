import type { CacheEntry } from '@/store/github/cache/cache-model'

export const MAX_CACHE_ENTRIES = 150
// Heavy multi-issue search/list caches hold full issue arrays per query key; bound tighter than single-issue caches.
export const MAX_COLLECTION_CACHE_ENTRIES = 24

export function evictStaleEntries<T>(
  cache: Record<string, CacheEntry<T>>,
  maxEntries = MAX_CACHE_ENTRIES
): Record<string, CacheEntry<T>> {
  const keys = Object.keys(cache)
  if (keys.length <= maxEntries) {
    return cache
  }
  const sorted = keys.sort((a, b) => (cache[a]?.fetchedAt ?? 0) - (cache[b]?.fetchedAt ?? 0))
  const pruned: Record<string, CacheEntry<T>> = {}
  for (const key of sorted.slice(sorted.length - maxEntries)) {
    pruned[key] = cache[key]
  }
  return pruned
}
