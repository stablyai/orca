import type { BrowserHistoryEntry } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  LOOPBACK_LOCALHOST_HOSTS,
  normalizeLocalhostHostname
} from '../../../../../shared/workspace/ports/localhost-worktree-labels'
import { formatBrowserPaletteUrl } from '../palette/browser-palette-search'
import {
  includesComposedSearchText,
  matchComposedSearchText,
  toComposedSearchQuery,
  type ComposedSearchQuery
} from '../../../../../shared/quick-open/quick-open-path-search'

/** Compared before frecency, so "the site you meant" always beats "appears somewhere". */
export type BrowserHistoryMatchTier = 'host-prefix' | 'host-substring' | 'title' | 'url-tail'

const TIER_RANK: Record<BrowserHistoryMatchTier, number> = {
  'host-prefix': 0,
  'host-substring': 1,
  title: 2,
  'url-tail': 3
}

const MAX_VISIT_COUNT_BONUS = 50
const RECENCY_BONUS_HOURS = 24

export type PreparedBrowserHistoryEntry = {
  entry: BrowserHistoryEntry
  lowerUrl: string
  lowerTitle: string
  lowerHost: string
  /** The host as visited, www. kept, for queries typed with www. */
  lowerRawHost: string
  frecencyBase: number
}

export type BrowserHistoryMatch = {
  entry: BrowserHistoryEntry
  tier: BrowserHistoryMatchTier
  score: number
}

const NO_MATCHES: readonly BrowserHistoryMatch[] = []
const preparedHistoryCache = new WeakMap<
  readonly BrowserHistoryEntry[],
  readonly PreparedBrowserHistoryEntry[]
>()

function historyRawHost(url: string): string {
  try {
    return new URL(url).host.toLowerCase()
  } catch {
    return ''
  }
}

function stripWww(host: string): string {
  return host.replace(/^www\./, '')
}

export function historyHost(url: string): string {
  return stripWww(historyRawHost(url))
}

export function formatBrowserHistoryUrl(url: string): string {
  return stripWww(formatBrowserPaletteUrl(url))
}

// Prepare lowercased URL/title once per open instead of rescanning them on every keystroke.
export function prepareBrowserHistoryEntries(
  entries: readonly BrowserHistoryEntry[]
): readonly PreparedBrowserHistoryEntry[] {
  const cached = preparedHistoryCache.get(entries)
  if (cached) {
    return cached
  }
  const prepared = entries.map((entry) => {
    const lowerRawHost = historyRawHost(entry.url)
    return {
      entry,
      lowerUrl: entry.url.toLowerCase(),
      lowerTitle: entry.title.toLowerCase(),
      lowerHost: stripWww(lowerRawHost),
      lowerRawHost,
      frecencyBase: Math.min(entry.visitCount, MAX_VISIT_COUNT_BONUS)
    }
  })
  preparedHistoryCache.set(entries, prepared)
  return prepared
}

function frecencyScore(prepared: PreparedBrowserHistoryEntry, now: number): number {
  const ageHours = (now - prepared.entry.lastVisitedAt) / (1000 * 60 * 60)
  // Clamped both ends: a future lastVisitedAt must not buy more than a fresh visit.
  return (
    prepared.frecencyBase +
    Math.min(RECENCY_BONUS_HOURS, Math.max(0, RECENCY_BONUS_HOURS - ageHours))
  )
}

function matchesPrefix(text: string, query: ComposedSearchQuery): boolean {
  return (
    matchComposedSearchText(text, query, (candidate, needle) =>
      candidate.startsWith(needle) ? true : null
    ) !== null
  )
}

function matchTier(
  prepared: PreparedBrowserHistoryEntry,
  query: ComposedSearchQuery,
  queryHasWww: boolean
): BrowserHistoryMatchTier | null {
  // Why the raw host for www. queries: stripping the query instead would let every non-www host
  // sharing the rest of the prefix outrank the www site the user is typing.
  const host = queryHasWww ? prepared.lowerRawHost : prepared.lowerHost
  // Workspace-doc URLs are filesystem paths; their deliberate path prefixes deserve the host-prefix tier.
  const prefixTarget = host === '' ? prepared.lowerUrl : host
  // Preserve full-URL matching while ranking bare hosts by host.
  if (matchesPrefix(prefixTarget, query) || matchesPrefix(prepared.lowerUrl, query)) {
    return 'host-prefix'
  }
  if (includesComposedSearchText(host, query)) {
    return 'host-substring'
  }
  if (includesComposedSearchText(prepared.lowerTitle, query)) {
    return 'title'
  }
  return includesComposedSearchText(prepared.lowerUrl, query) ? 'url-tail' : null
}

export function matchBrowserHistory({
  includeUrlTail = true,
  limit,
  now = Date.now(),
  prepared,
  query
}: {
  /** The omnibox drops path/query-only matches; the address bar keeps them, sorted last. */
  includeUrlTail?: boolean
  limit: number
  now?: number
  prepared: readonly PreparedBrowserHistoryEntry[]
  query: string
}): readonly BrowserHistoryMatch[] {
  const foldedQuery = toComposedSearchQuery(query.trim())
  if (foldedQuery.lower === '' || limit <= 0 || prepared.length === 0) {
    return NO_MATCHES
  }
  const queryHasWww = foldedQuery.lower.startsWith('www.')
  const matches: BrowserHistoryMatch[] = []
  for (const candidate of prepared) {
    const tier = matchTier(candidate, foldedQuery, queryHasWww)
    if (tier === null || (tier === 'url-tail' && !includeUrlTail)) {
      continue
    }
    matches.push({ entry: candidate.entry, tier, score: frecencyScore(candidate, now) })
  }
  if (matches.length === 0) {
    return NO_MATCHES
  }
  // Break ties by URL so reordered snapshots cannot wobble otherwise-equal results.
  matches.sort(
    (a, b) =>
      TIER_RANK[a.tier] - TIER_RANK[b.tier] ||
      b.score - a.score ||
      b.entry.lastVisitedAt - a.entry.lastVisitedAt ||
      a.entry.normalizedUrl.localeCompare(b.entry.normalizedUrl)
  )
  return matches.slice(0, limit)
}

// Why loopback is out: dev servers come and go, so the new-tab page lists the live ones instead.
function isTopSiteCandidate(url: string): boolean {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false
    }
    const hostname = normalizeLocalhostHostname(parsed.hostname)
    return !LOOPBACK_LOCALHOST_HOSTS.has(hostname) && !hostname.endsWith('.localhost')
  } catch {
    return false
  }
}

/** New-tab tiles, one per page as Chrome does, so removing a tile removes exactly that page. */
export function rankBrowserTopSites({
  limit,
  now = Date.now(),
  prepared
}: {
  limit: number
  now?: number
  prepared: readonly PreparedBrowserHistoryEntry[]
}): readonly BrowserHistoryEntry[] {
  return prepared
    .filter((candidate) => isTopSiteCandidate(candidate.entry.url))
    .map((candidate) => ({ entry: candidate.entry, score: frecencyScore(candidate, now) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.entry.lastVisitedAt - a.entry.lastVisitedAt ||
        a.entry.normalizedUrl.localeCompare(b.entry.normalizedUrl)
    )
    .slice(0, limit)
    .map((ranked) => ranked.entry)
}
