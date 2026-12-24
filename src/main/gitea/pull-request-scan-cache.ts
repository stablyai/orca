import { noteProviderCacheAnswer } from '../source-control/hosted-review-provider-read'
import type { RawGiteaPullRequest } from './pull-request-mappers'

export type GiteaPullRequestPage = { list: RawGiteaPullRequest[]; hasMore?: boolean }
export type GiteaPullRequestPageFetcher = (page: number) => Promise<GiteaPullRequestPage | null>

type GiteaPullRequestScanResult = {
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
// Each payload can retain hundreds of PRs; TTL alone does not bound session memory.
const MAX_SCAN_CACHE_ENTRIES = 32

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
  while (scanCache.size > MAX_SCAN_CACHE_ENTRIES) {
    const oldestKey = scanCache.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    removeScanCacheEntry(oldestKey)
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

/** Share unfiltered pages so card refresh bursts cannot overload self-hosted servers. */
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
      // Self-hosted servers cap page size below our limit (Gitea MAX_RESPONSE_ITEMS),
      // so a short page does not mean the scan saw everything — trust the Link header
      // when the fetcher reports it, and only fall back to length heuristics otherwise.
      if (pageResult.hasMore === false) {
        status = 'complete'
        break
      }
      if (pageResult.hasMore === undefined && pageResult.list.length < pageLimit) {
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

/** Invalidate after mutations to prevent stale missing-review results. */
export function invalidateGiteaPullRequestScan(repoKey: string): void {
  removeScanCacheEntry(repoKey)
  inFlightScans.delete(repoKey)
  if ((activeScanCounts.get(repoKey) ?? 0) > 0) {
    scanGenerations.set(repoKey, (scanGenerations.get(repoKey) ?? 0) + 1)
  } else {
    scanGenerations.delete(repoKey)
  }
}

/** New credentials can turn any earlier listing around. */
export function invalidateGiteaPullRequestScans(): void {
  for (const repoKey of new Set([...scanCache.keys(), ...inFlightScans.keys()])) {
    invalidateGiteaPullRequestScan(repoKey)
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
