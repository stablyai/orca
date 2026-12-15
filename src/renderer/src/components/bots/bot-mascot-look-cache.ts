// Bounded LRU cache of already-decoded outfit looks keyed by (mascot, outfit, size) so warm
// virtualized remounts paint dressed on frame 1 without waiting for ResizeObserver or re-decoding.
import type { ResolvedMascotLook } from './bot-mascot-look-stage-state'

const MAX_DECODED_LOOK_CACHE = 128
const decodedLookCache = new Map<string, ResolvedMascotLook>()

/** Pure lookup (safe during render) of a previously decoded look for `cacheKey`. */
export function peekDecodedMascotLook(cacheKey: string | null): ResolvedMascotLook | null {
  if (!cacheKey) {
    return null
  }
  return decodedLookCache.get(cacheKey) ?? null
}

/** Records a newly promoted (decoded) look under `cacheKey`, refreshing LRU order. */
export function rememberDecodedMascotLook(cacheKey: string | null, look: ResolvedMascotLook): void {
  if (!cacheKey) {
    return
  }
  decodedLookCache.delete(cacheKey)
  decodedLookCache.set(cacheKey, look)
  if (decodedLookCache.size > MAX_DECODED_LOOK_CACHE) {
    const oldest = decodedLookCache.keys().next()
    if (!oldest.done) {
      decodedLookCache.delete(oldest.value)
    }
  }
}

/** Evicts any cached look referencing a sheet URL that failed to load or decode. */
export function evictDecodedMascotLooksForUrl(url: string): void {
  for (const [key, look] of decodedLookCache) {
    if (look.face?.sheet === url || look.outfit?.sprite.sheet === url) {
      decodedLookCache.delete(key)
    }
  }
}
