import { noteProviderCacheAnswer } from '../source-control/hosted-review-provider-read'
import type { RawGiteaPullRequest } from './pull-request-mappers'

export type GiteaPullRequestPage = { list: RawGiteaPullRequest[]; hasMore?: boolean }
export type GiteaPullRequestPageFetcher = (page: number) => Promise<GiteaPullRequestPage | null>

export type GiteaPullRequestScanResult = {
  pullRequests: RawGiteaPullRequest[]
  status: 'complete' | 'capped' | 'failed'
}

type GiteaPullRequestScanEntry = {
  expiresAt: number
  expirationTimer: ReturnType<typeof setTimeout>
  result: GiteaPullRequestScanResult
}

// Absorb card-refresh bursts while promptly discovering externally created PRs.
const SCAN_TTL_MS = 30_000
// Retry failures sooner than successful listings so outages do not look like durable misses.
const FAILED_SCAN_RETRY_MS = 3_000
// TTL alone does not bound session memory. Counted in PRs, so small per-branch answers cannot evict whole scans.
const MAX_CACHED_PULL_REQUESTS = 8_000

const scanCache = new Map<string, GiteaPullRequestScanEntry>()
const inFlightScans = new Map<string, Promise<GiteaPullRequestScanResult>>()
// Fence in-flight scans so invalidation cannot recache pre-create listings.
const scanGenerations = new Map<string, number>()
const activeScanCounts = new Map<string, number>()

function removeScanCacheEntry(repoKey: string, expected?: GiteaPullRequestScanEntry): void {
  const entry = scanCache.get(repoKey)
  if (!entry || (expected && entry !== expected)) {
    return
  }
  clearTimeout(entry.expirationTimer)
  scanCache.delete(repoKey)
}

function rememberScanCacheEntry(repoKey: string, result: GiteaPullRequestScanResult): void {
  const ttlMs = result.status === 'failed' ? FAILED_SCAN_RETRY_MS : SCAN_TTL_MS
  removeScanCacheEntry(repoKey)
  let entry!: GiteaPullRequestScanEntry
  const expirationTimer = setTimeout(() => removeScanCacheEntry(repoKey, entry), ttlMs)
  expirationTimer.unref()
  entry = {
    expiresAt: Date.now() + ttlMs,
    expirationTimer,
    result
  }
  scanCache.set(repoKey, entry)
  let cachedCount = 0
  for (const [key, cached] of [...scanCache].toReversed()) {
    cachedCount += Math.max(1, cached.result.pullRequests.length)
    if (cachedCount > MAX_CACHED_PULL_REQUESTS && key !== repoKey) {
      removeScanCacheEntry(key)
    }
  }
}

function reusableScanCacheEntry(repoKey: string): GiteaPullRequestScanEntry | null {
  const entry = scanCache.get(repoKey)
  if (!entry) {
    return null
  }
  if (Date.now() >= entry.expiresAt) {
    removeScanCacheEntry(repoKey, entry)
    return null
  }
  // Refresh recency for users switching among repositories.
  scanCache.delete(repoKey)
  scanCache.set(repoKey, entry)
  return entry
}

/** Share listings so card refresh bursts cannot overload self-hosted servers. */
export async function scanGiteaPullRequests(
  repoKey: string,
  fetchPage: GiteaPullRequestPageFetcher,
  pageLimit: number,
  maxPages: number
): Promise<GiteaPullRequestScanResult> {
  const cached = reusableScanCacheEntry(repoKey)
  if (cached) {
    noteProviderCacheAnswer()
    return cached.result
  }
  const running = inFlightScans.get(repoKey)
  if (running) {
    noteProviderCacheAnswer()
    return running
  }
  const generation = scanGenerations.get(repoKey) ?? 0
  activeScanCounts.set(repoKey, (activeScanCounts.get(repoKey) ?? 0) + 1)
  const scan = (async () => {
    const pullRequests: RawGiteaPullRequest[] = []
    let status: GiteaPullRequestScanResult['status'] = 'capped'
    for (let page = 1; page <= maxPages; page++) {
      const pageResult = await fetchPage(page)
      if (!pageResult) {
        status = 'failed'
        break
      }
      pullRequests.push(...pageResult.list)
      // A server can cap pages below our limit, so a short page proves the end only without a Link header.
      if (!(pageResult.hasMore ?? pageResult.list.length >= pageLimit)) {
        status = 'complete'
        break
      }
    }
    const result = { pullRequests, status }
    if ((scanGenerations.get(repoKey) ?? 0) === generation) {
      rememberScanCacheEntry(repoKey, result)
    }
    return result
  })()
  inFlightScans.set(repoKey, scan)
  try {
    return await scan
  } finally {
    if (inFlightScans.get(repoKey) === scan) {
      inFlightScans.delete(repoKey)
    }
    const activeScans = (activeScanCounts.get(repoKey) ?? 1) - 1
    if (activeScans > 0) {
      activeScanCounts.set(repoKey, activeScans)
    } else {
      activeScanCounts.delete(repoKey)
      scanGenerations.delete(repoKey)
    }
  }
}

function invalidateScanKey(scanKey: string): void {
  removeScanCacheEntry(scanKey)
  inFlightScans.delete(scanKey)
  if ((activeScanCounts.get(scanKey) ?? 0) > 0) {
    scanGenerations.set(scanKey, (scanGenerations.get(scanKey) ?? 0) + 1)
  } else {
    scanGenerations.delete(scanKey)
  }
}

/** Invalidate every listing of a repository after mutations to prevent stale missing-review results. */
export function invalidateGiteaPullRequestScan(repoKey: string): void {
  for (const scanKey of new Set([...scanCache.keys(), ...inFlightScans.keys()])) {
    if (scanKey === repoKey || scanKey.startsWith(`${repoKey}::`)) {
      invalidateScanKey(scanKey)
    }
  }
}

/** New credentials can turn any earlier listing around. */
export function invalidateGiteaPullRequestScans(): void {
  for (const scanKey of new Set([...scanCache.keys(), ...inFlightScans.keys()])) {
    invalidateScanKey(scanKey)
  }
}

export function _resetGiteaPullRequestScanCache(): void {
  for (const repoKey of scanCache.keys()) {
    removeScanCacheEntry(repoKey)
  }
  inFlightScans.clear()
  scanGenerations.clear()
  activeScanCounts.clear()
}
