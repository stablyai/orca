import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'

/** Below this count a picker fits on screen without search chrome. */
export const PICKER_SEARCH_MIN_ITEMS = 6

export type PickerListItem = { id: string; label: string; detail?: string }

/** Multi-word, NFC/NFD-aware search; items whose label matches every word rank above detail-only matches. */
export function filterPickerItems<T extends PickerListItem>(
  items: readonly T[],
  query: string
): T[] {
  const trimmed = query.trim()
  if (trimmed.length === 0) {
    return [...items]
  }
  const tokens = trimmed
    .toLocaleLowerCase()
    .split(/\s+/)
    .map((token) => toComposedSearchQuery(token))
  const labelMatches: T[] = []
  const detailMatches: T[] = []
  for (const item of items) {
    const label = item.label.toLocaleLowerCase()
    if (tokens.every((token) => includesComposedSearchText(label, token))) {
      labelMatches.push(item)
      continue
    }
    const combined = item.detail ? `${label} ${item.detail.toLocaleLowerCase()}` : label
    if (tokens.every((token) => includesComposedSearchText(combined, token))) {
      detailMatches.push(item)
    }
  }
  return [...labelMatches, ...detailMatches]
}
