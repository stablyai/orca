import type { BotActiveWorkSection } from '../chats/bot-active-work'

const FRESH_MS = 15_000
const MAX_CACHE_ENTRIES = 128

export type ActiveWorkScan = {
  section: Promise<BotActiveWorkSection>
  itemUnchanged?: (uid: string | undefined) => boolean
}
type Cached = ActiveWorkScan & {
  wallAt: number
  monoAt: number
  explicitNow: boolean
}

const monotonicNow = (): number =>
  typeof performance !== 'undefined' ? performance.now() : Date.now()
const withinFresh = (now: number, at: number): boolean => now >= at && now - at < FRESH_MS
const isFresh = (entry: Cached, wallNow: number, monoNow: number): boolean =>
  withinFresh(wallNow, entry.wallAt) && (entry.explicitNow || withinFresh(monoNow, entry.monoAt))

// Completed scans expire independently of the in-flight read, even if no other turns arrive.
export function createActiveWorkCache() {
  const cache = new Map<string, Cached>()
  let expiryTimer: ReturnType<typeof setTimeout> | null = null

  const pruneAndCap = (wallNow: number, monoNow: number, explicitNow: boolean): void => {
    for (const [entryKey, entry] of cache) {
      if (entry.explicitNow === explicitNow && !isFresh(entry, wallNow, monoNow)) {
        cache.delete(entryKey)
      }
    }
    for (const entryKey of cache.keys()) {
      if (cache.size <= MAX_CACHE_ENTRIES) {
        break
      }
      cache.delete(entryKey)
    }
  }

  const scheduleExpiry = (): void => {
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer)
      expiryTimer = null
    }
    let nextExpireAt = Number.POSITIVE_INFINITY
    for (const entry of cache.values()) {
      if (!entry.explicitNow) {
        nextExpireAt = Math.min(nextExpireAt, entry.monoAt + FRESH_MS)
      }
    }
    if (nextExpireAt === Number.POSITIVE_INFINITY) {
      return
    }
    expiryTimer = setTimeout(
      () => {
        expiryTimer = null
        pruneAndCap(Date.now(), monotonicNow(), false)
        scheduleExpiry()
      },
      Math.max(1, Math.min(FRESH_MS, nextExpireAt - monotonicNow()))
    )
    expiryTimer.unref?.()
  }

  return {
    get(key: string, startedAt: number, explicitNow: boolean): ActiveWorkScan | undefined {
      const monoNow = monotonicNow()
      pruneAndCap(startedAt, monoNow, explicitNow)
      const hit = cache.get(key)
      if (!hit || !isFresh(hit, startedAt, monoNow)) {
        return undefined
      }
      cache.delete(key)
      cache.set(key, hit)
      return hit
    },
    set(key: string, scan: ActiveWorkScan, now?: number): void {
      const explicitNow = now !== undefined
      const wallAt = now ?? Date.now()
      const monoAt = monotonicNow()
      cache.delete(key)
      cache.set(key, { ...scan, wallAt, monoAt, explicitNow })
      pruneAndCap(wallAt, monoAt, explicitNow)
      if (!explicitNow && expiryTimer === null) {
        scheduleExpiry()
      }
    }
  }
}
