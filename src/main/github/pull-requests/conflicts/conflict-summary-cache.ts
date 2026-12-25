import { GitCommandTimeoutError } from '../../../../shared/git/commands/git-command-timeout'
import type { PRConflictSummary } from '../../../../shared/github/pull-requests/pull-request-types'
import { dedupeInFlightRun } from '../../../runtime/concurrency/in-flight-run-dedupe'

// Throttle even manual refreshes to one base fetch per minute; GitHub recomputes mergeability asynchronously.
export const CONFLICT_SUMMARY_BASE_FETCH_WINDOW_MS = 60_000

// TTL alone cannot bound retained repositories and PRs in a long-lived process.
const BASE_OID_CACHE_MAX = 64
const SUMMARY_CACHE_MAX = 128

export type FreshBaseTipResolution =
  | { kind: 'resolved'; oid: string }
  | { kind: 'fallback-unresolved' }

type CachedBaseTipResolution = {
  oid: string | null
  resolvedAt: number
}

type CachedSummary = {
  backgroundTimeout: boolean
  value: PRConflictSummary | undefined
  // Success depends on immutable OIDs; failure can recover when later fetches supply missing objects.
  staleAt: number | null
}

const baseOidCache = new Map<string, CachedBaseTipResolution>()
const summaryCache = new Map<string, CachedSummary>()
const inFlightBaseOidResolves = new Map<string, Promise<FreshBaseTipResolution>>()
const inFlightSummaryDerivations = new Map<string, Promise<PRConflictSummary | undefined>>()

// Git binaries, filesystems and remote access differ across native/WSL runtimes.
export function getConflictSummaryGitRuntimeKey(wslDistro: string | undefined): string {
  return wslDistro ? `wsl:${wslDistro}` : 'local:host'
}

// Paths and refs may contain printable delimiters; structural encoding prevents key collisions.
export function buildConflictSummaryCacheKey(...parts: string[]): string {
  return JSON.stringify(parts)
}

export function readFreshBaseTipResolution(baseKey: string): FreshBaseTipResolution | null {
  const entry = baseOidCache.get(baseKey)
  if (!entry) {
    return null
  }
  if (Date.now() - entry.resolvedAt >= CONFLICT_SUMMARY_BASE_FETCH_WINDOW_MS) {
    baseOidCache.delete(baseKey)
    return null
  }
  return entry.oid ? { kind: 'resolved', oid: entry.oid } : { kind: 'fallback-unresolved' }
}

export function storeResolvedBaseTip(baseKey: string, oid: string): void {
  setBoundedMapEntry(baseOidCache, baseKey, { oid, resolvedAt: Date.now() }, BASE_OID_CACHE_MAX)
}

export function rememberUnresolvedBaseTip(baseKey: string): void {
  setBoundedMapEntry(
    baseOidCache,
    baseKey,
    { oid: null, resolvedAt: Date.now() },
    BASE_OID_CACHE_MAX
  )
}

function readCachedSummary(summaryKey: string): CachedSummary | null {
  const entry = summaryCache.get(summaryKey)
  if (!entry) {
    return null
  }
  if (entry.staleAt !== null && Date.now() >= entry.staleAt) {
    summaryCache.delete(summaryKey)
    return null
  }
  return entry
}

function storeCachedSummary(
  summaryKey: string,
  value: PRConflictSummary | undefined,
  backgroundTimeout = false
): void {
  setBoundedMapEntry(
    summaryCache,
    summaryKey,
    {
      value,
      backgroundTimeout,
      staleAt: value === undefined ? Date.now() + CONFLICT_SUMMARY_BASE_FETCH_WINDOW_MS : null
    },
    SUMMARY_CACHE_MAX
  )
}

export function dedupeBaseOidResolve(
  key: string,
  factory: () => Promise<FreshBaseTipResolution>
): Promise<FreshBaseTipResolution> {
  return dedupeInFlightRun(inFlightBaseOidResolves, key, factory)
}

export async function cachedConflictSummary(
  key: string,
  background: boolean,
  derive: () => Promise<PRConflictSummary>
): Promise<PRConflictSummary | undefined> {
  const cached = readCachedSummary(key)
  if (cached && (background || !cached.backgroundTimeout)) {
    return cached.value
  }
  const run = () =>
    dedupeInFlightRun(inFlightSummaryDerivations, key, async () => {
      try {
        const summary = await derive()
        storeCachedSummary(key, summary)
        return summary
      } catch (error) {
        storeCachedSummary(key, undefined, background && error instanceof GitCommandTimeoutError)
        return undefined
      }
    })
  // A manual refresh joining a timed-out preview gets one attempt with its full budget.
  const result = await run()
  return !result && !background && readCachedSummary(key)?.backgroundTimeout ? run() : result
}

function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  if (map.has(key)) {
    map.delete(key)
  }
  map.set(key, value)
  while (map.size > maxEntries) {
    const oldest = map.keys().next()
    if (oldest.done) {
      return
    }
    map.delete(oldest.value)
  }
}
