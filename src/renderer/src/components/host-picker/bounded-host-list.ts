import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  matchComposedSearchText,
  toComposedSearchQuery,
  type ComposedSearchQuery
} from '../../../../shared/quick-open/quick-open-path-search'

// Why: a generated ~/.ssh/config can import >10k hosts; a row each made one list cost GBs of DOM.
export const HOST_LIST_ROW_LIMIT = 50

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
  query: ComposedSearchQuery
): number | null {
  const rank = matchComposedSearchText(foldSearchText(host.label), query, rankText)
  if (rank !== null || !host.searchText) {
    return rank
  }
  return includesComposedSearchText(foldSearchText(host.searchText), query) ? 2 : null
}

/** Rank exact/prefix/substring matches with stable ties; cap pinned and other hosts separately so neither crowds out the other. */
export function boundHostList<T extends { id: string; label: string; searchText?: string }>(
  hosts: readonly T[],
  options: { query?: string; pinnedIds?: ReadonlySet<string>; limit?: number } = {}
): BoundedHostList<T> {
  const { pinnedIds, limit = HOST_LIST_ROW_LIMIT } = options
  const query = toComposedSearchQuery(foldSearchText((options.query ?? '').trim()))
  const ranked: { host: T; rank: number; index: number }[] = []
  hosts.forEach((host, index) => {
    const rank = matchRank(host, query)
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
