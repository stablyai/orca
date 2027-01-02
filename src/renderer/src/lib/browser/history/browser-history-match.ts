import type { BrowserHistoryEntry } from '#shared/browser/workspaces/browser-workspace-types'
import { isWildcardBindHost } from '#shared/browser/navigation/browser-url'
import { foldSearchText } from '#shared/locale-lowercase-index'
import { isLoopbackAddress } from '#shared/network/loopback-address'
import { normalizeBrowserHistoryUrl } from '#shared/workspace-session/workspace-session-browser-history'
import { formatBrowserPaletteUrl } from '../palette/browser-palette-search'
import {
  composeQuickOpenText,
  toComposedSearchQuery,
  toSearchWords,
  type ComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'

/** Compared before frecency, so "the site you meant" always beats "appears somewhere". */
type BrowserHistoryMatchTier = 'host-prefix' | 'host-substring' | 'title' | 'url-tail'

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
  webHostname: string
  lowerRootSuffix: string
  /** The address as displayed, without its scheme or www., for typing its visible prefix. */
  lowerDisplayUrl: string
  /** The address without its scheme, www. kept, for www. queries that include a path. */
  lowerSchemeLessUrl: string
  frecencyBase: number
}

type BrowserHistoryMatch = {
  entry: BrowserHistoryEntry
  tier: BrowserHistoryMatchTier
  score: number
}

const NO_MATCHES: readonly BrowserHistoryMatch[] = []
const preparedHistoryCache = new WeakMap<
  readonly BrowserHistoryEntry[],
  readonly PreparedBrowserHistoryEntry[]
>()

function parseHistoryUrl(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

function stripWww(host: string): string {
  return host.replace(/^www\./, '')
}

export function historyHost(url: string): string {
  return stripWww(parseHistoryUrl(url)?.host.toLowerCase() ?? '')
}

export function formatBrowserHistoryUrl(url: string): string {
  return stripWww(formatBrowserPaletteUrl(url))
}

export function isVisitedBrowserUrl(entries: readonly BrowserHistoryEntry[], url: string): boolean {
  const normalizedUrl = normalizeBrowserHistoryUrl(url)
  return entries.some((entry) => entry.normalizedUrl === normalizedUrl)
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
    const parsed = parseHistoryUrl(entry.url)
    const isWeb = parsed?.protocol === 'http:' || parsed?.protocol === 'https:'
    const lowerRawHost = parsed?.host.toLowerCase() ?? ''
    const lowerUrl = foldSearchText(entry.url)
    const lowerSchemeLessUrl = lowerUrl.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    return {
      entry,
      lowerUrl,
      lowerTitle: foldSearchText(entry.title),
      lowerHost: stripWww(lowerRawHost),
      lowerRawHost,
      webHostname: isWeb ? parsed.hostname : '',
      // The displayed root URL omits both the slash and an empty query before a fragment.
      lowerRootSuffix:
        isWeb && parsed.pathname === '/' && (parsed.search || parsed.hash)
          ? foldSearchText(parsed.search + parsed.hash)
          : '',
      lowerDisplayUrl: stripWww(lowerSchemeLessUrl),
      lowerSchemeLessUrl,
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

type ComposedFieldKey =
  | 'lowerUrl'
  | 'lowerTitle'
  | 'lowerHost'
  | 'lowerRawHost'
  | 'lowerDisplayUrl'
  | 'lowerSchemeLessUrl'
type ComposedFieldCache = Partial<Record<ComposedFieldKey, string>>

const composedFieldCache = new WeakMap<PreparedBrowserHistoryEntry, ComposedFieldCache>()

// Composed forms are populated lazily so ASCII typing pays nothing and repeated non-ASCII keystrokes avoid re-normalizing.
function getComposedField(prepared: PreparedBrowserHistoryEntry, field: ComposedFieldKey): string {
  let cache = composedFieldCache.get(prepared)
  if (cache === undefined) {
    cache = {}
    composedFieldCache.set(prepared, cache)
  }
  let composed = cache[field]
  if (composed === undefined) {
    composed = composeQuickOpenText(prepared[field])
    cache[field] = composed
  }
  return composed
}

// Plain match first keeps ASCII hits like 'cafe' in NFD 'Café'; composed fallback matches NFC/NFD pairs.
function matchesFieldPrefix(
  prepared: PreparedBrowserHistoryEntry,
  field: ComposedFieldKey,
  query: ComposedSearchQuery
): boolean {
  const lower = prepared[field]
  if (lower.startsWith(query.lower)) {
    return true
  }
  if (query.composed === null) {
    return false
  }
  const composed = getComposedField(prepared, field)
  return (
    !(composed === lower && query.composed === query.lower) && composed.startsWith(query.composed)
  )
}

function matchesFieldSubstring(
  prepared: PreparedBrowserHistoryEntry,
  field: ComposedFieldKey,
  query: ComposedSearchQuery
): boolean {
  const lower = prepared[field]
  if (lower.includes(query.lower)) {
    return true
  }
  if (query.composed === null) {
    return false
  }
  const composed = getComposedField(prepared, field)
  return (
    !(composed === lower && query.composed === query.lower) && composed.includes(query.composed)
  )
}

function matchMultiWordTier(
  prepared: PreparedBrowserHistoryEntry,
  words: readonly ComposedSearchQuery[],
  hostField: ComposedFieldKey,
  hasHost: boolean,
  includeUrlTail: boolean
): BrowserHistoryMatchTier | null {
  if (hasHost && words.every((word) => matchesFieldSubstring(prepared, hostField, word))) {
    return 'host-substring'
  }
  if (
    words.every(
      (word) =>
        matchesFieldSubstring(prepared, 'lowerTitle', word) ||
        (hasHost && matchesFieldSubstring(prepared, hostField, word))
    )
  ) {
    return 'title'
  }
  return includeUrlTail &&
    words.every(
      (word) =>
        matchesFieldSubstring(prepared, 'lowerTitle', word) ||
        matchesFieldSubstring(prepared, 'lowerUrl', word)
    )
    ? 'url-tail'
    : null
}

function matchTier(
  prepared: PreparedBrowserHistoryEntry,
  query: ComposedSearchQuery,
  words: readonly ComposedSearchQuery[],
  queryHasWww: boolean,
  includeUrlTail: boolean
): BrowserHistoryMatchTier | null {
  // Why the raw host for www. queries: stripping the query instead would let every non-www host
  // sharing the rest of the prefix outrank the www site the user is typing.
  const hostField: ComposedFieldKey = queryHasWww ? 'lowerRawHost' : 'lowerHost'
  const hasHost = prepared[hostField] !== ''
  // People type the displayed address without a scheme; the bare host alone misses its path.
  const visibleUrlField: ComposedFieldKey = queryHasWww ? 'lowerSchemeLessUrl' : 'lowerDisplayUrl'
  // Preserve full-URL matching while ranking bare hosts by host; workspace-doc paths have no host.
  if (
    (hasHost && matchesFieldPrefix(prepared, hostField, query)) ||
    matchesFieldPrefix(prepared, 'lowerUrl', query) ||
    matchesFieldPrefix(prepared, visibleUrlField, query) ||
    (prepared.lowerRootSuffix !== '' &&
      hasHost &&
      query.lower.startsWith(prepared[hostField]) &&
      prepared.lowerRootSuffix.startsWith(query.lower.slice(prepared[hostField].length)))
  ) {
    return 'host-prefix'
  }
  if (hasHost && matchesFieldSubstring(prepared, hostField, query)) {
    return 'host-substring'
  }
  if (matchesFieldSubstring(prepared, 'lowerTitle', query)) {
    return 'title'
  }
  if (includeUrlTail && matchesFieldSubstring(prepared, 'lowerUrl', query)) {
    return 'url-tail'
  }
  if (words.length > 1 || (words.length === 1 && words[0].lower !== query.lower)) {
    return matchMultiWordTier(prepared, words, hostField, hasHost, includeUrlTail)
  }
  return null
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
  const foldedQuery = toComposedSearchQuery(foldSearchText(query.trim()))
  if (foldedQuery.lower === '' || limit <= 0 || prepared.length === 0) {
    return NO_MATCHES
  }
  const searchWords = toSearchWords(query)
  const queryHasWww = foldedQuery.lower.startsWith('www.')
  const matches: BrowserHistoryMatch[] = []
  for (const candidate of prepared) {
    const tier = matchTier(candidate, foldedQuery, searchWords, queryHasWww, includeUrlTail)
    if (tier === null) {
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
function isTopSiteCandidate({ webHostname }: PreparedBrowserHistoryEntry): boolean {
  const hostname = webHostname.replace(/\.$/, '')
  return hostname !== '' && !isLoopbackAddress(hostname) && !isWildcardBindHost(hostname)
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
    .filter(isTopSiteCandidate)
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
