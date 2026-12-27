// A past decode is a hint. The browser can evict the sheet independently of this bounded LRU.
import type { BotMascotTileLook } from './bot-mascot-look'

const MAX_DECODED_LOOK_CACHE = 128
const decodedLookCache = new Map<string, BotMascotTileLook>()

/** Pure lookup (safe during render) of a previously decoded look for `cacheKey`. */
export function peekDecodedMascotLook(cacheKey: string | null): BotMascotTileLook | null {
  return cacheKey ? (decodedLookCache.get(cacheKey) ?? null) : null
}

/** Records a newly promoted (decoded) look under `cacheKey`, refreshing LRU order. */
export function rememberDecodedMascotLook(look: BotMascotTileLook): void {
  const { cacheKey } = look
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

export function touchDecodedMascotLook(look: BotMascotTileLook): void {
  if (peekDecodedMascotLook(look.cacheKey) === look) {
    rememberDecodedMascotLook(look)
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
