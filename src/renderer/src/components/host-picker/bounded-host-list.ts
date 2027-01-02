import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  matchComposedSearchText,
  toComposedSearchQuery,
  type ComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'

// Why: a generated ~/.ssh/config can import >10k hosts; a row each made one list cost GBs of DOM.
export const HOST_LIST_ROW_LIMIT = 50
const SEARCH_WORD_SEPARATOR = /\s+/

export type BoundedHostList<T> = {
  shown: T[]
  /** Hosts matching the query that the limits left out. */
  hiddenCount: number
}

function rankText(text: string, needle: string): number | null {
  if (text === needle) {
    return 0
  }
  if (text.startsWith(needle)) {
    return 1
  }
  return text.includes(needle) ? 2 : null
}

/**
 * 0 exact name, 1 name prefix, 2 substring of the name or `searchText`; null for no match.
 * Matches NFD (macOS) spellings against a composed query, and vice versa.
 */
function matchRank(
  host: { label: string; searchText?: string },
  query: ComposedSearchQuery,
  words: readonly ComposedSearchQuery[]
): number | null {
  const foldedLabel = foldSearchText(host.label)
  const rank = matchComposedSearchText(foldedLabel, query, rankText)
  if (rank !== null) {
    return rank
  }
  const foldedSearchText = host.searchText ? foldSearchText(host.searchText) : ''
  if (foldedSearchText && includesComposedSearchText(foldedSearchText, query)) {
    return 2
  }
  if (words.length === 0 || (words.length === 1 && words[0].lower === query.lower)) {
    return null
  }
  const combined = foldedSearchText ? `${foldedLabel}\n${foldedSearchText}` : foldedLabel
  return words.every((word) => includesComposedSearchText(combined, word)) ? 2 : null
}

/** Rank exact/prefix/substring matches with stable ties; cap pinned and other hosts separately so neither crowds out the other. */
export function boundHostList<T extends { id: string; label: string; searchText?: string }>(
  hosts: readonly T[],
  options: { query?: string; pinnedIds?: ReadonlySet<string>; limit?: number } = {}
): BoundedHostList<T> {
  const { pinnedIds, limit = HOST_LIST_ROW_LIMIT } = options
  const foldedQuery = foldSearchText((options.query ?? '').trim())
  const query = toComposedSearchQuery(foldedQuery)
  const words = foldedQuery
    ? [...new Set(foldedQuery.split(SEARCH_WORD_SEPARATOR))]
        .filter(Boolean)
        .map(toComposedSearchQuery)
    : []
  const ranked: { host: T; rank: number; index: number }[] = []
  hosts.forEach((host, index) => {
    const rank = matchRank(host, query, words)
    if (rank !== null) {
      ranked.push({ host, rank, index })
    }
  })
  ranked.sort((a, b) => a.rank - b.rank)
  const pinned = ranked.filter((entry) => pinnedIds?.has(entry.host.id) === true)
  const others = ranked.filter((entry) => pinnedIds?.has(entry.host.id) !== true)
  const kept = [...pinned.slice(0, limit), ...others.slice(0, limit)]
  kept.sort((a, b) => a.rank - b.rank || a.index - b.index)
  return {
    shown: kept.map((entry) => entry.host),
    hiddenCount: Math.max(0, pinned.length - limit) + Math.max(0, others.length - limit)
  }
}
