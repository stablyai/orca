import { createHash } from 'node:crypto'

const CACHE_LIMIT = 200
const CACHE_MAX_CHARS = 500_000
const cache = new Map<string, string>()
let cacheChars = 0

export function translationCacheKey(text: string, target: string): string {
  return createHash('sha256').update(`${target}\0${text}`).digest('hex')
}

export function translationCacheGet(key: string): string | undefined {
  const value = cache.get(key)
  if (value === undefined) {
    return undefined
  }
  cache.delete(key)
  cache.set(key, value)
  return value
}

export function translationCacheStore(key: string, value: string): void {
  if (value.length > CACHE_MAX_CHARS) {
    return
  }
  const existing = cache.get(key)
  if (existing !== undefined) {
    cache.delete(key)
    cacheChars -= existing.length
  }
  while (
    cache.size > 0 &&
    (cache.size >= CACHE_LIMIT || cacheChars + value.length > CACHE_MAX_CHARS)
  ) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) {
      break
    }
    const evicted = cache.get(oldest)
    cache.delete(oldest)
    if (evicted !== undefined) {
      cacheChars -= evicted.length
    }
  }
  cache.set(key, value)
  cacheChars += value.length
}
