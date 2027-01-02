import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  type ComposedSearchQuery,
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { compareDisplayName } from '#shared/worktree/display-name-order'
import type { PaletteFilterOption } from './palette-filter-options'

export const FILTER_OPTION_ROW_HEIGHT = 32

export const FILTER_OPTION_LIST_MAX_HEIGHT = 280

/** Collapse large selected groups so unselected options remain discoverable; chips still remove individual selections. */
const FILTER_OPTION_MAX_PINNED_SELECTED = 12

export type FilterOptionRankMode = 'registry' | 'popularity'

type RankedPaletteFilterOptions = {
  /** Selected (when not collapsed) then unselected — full list; UI virtualizes. */
  ordered: readonly PaletteFilterOption[]
  selectedCount: number
  unselectedCount: number
  /** Unselected match ids in list order — used by "Select all matching". */
  unselectedIds: readonly string[]
  /** Selected rows omitted from ordered because there were too many to pin. */
  selectedCollapsed: boolean
}

const SEARCH_WORD_SEPARATOR = /\s+/

function toSearchWords(query: string): readonly ComposedSearchQuery[] {
  const trimmed = query.trim()
  if (trimmed.length === 0) {
    return []
  }
  return [...new Set(foldSearchText(trimmed).split(SEARCH_WORD_SEPARATOR))].map(
    toComposedSearchQuery
  )
}

export function buildPaletteFilterOptionSearchText(label: string, detail: string): string {
  return foldSearchText(detail ? `${label} ${detail}` : label)
}

function compareByPopularity(a: PaletteFilterOption, b: PaletteFilterOption): number {
  const countDelta = b.count - a.count
  if (countDelta !== 0) {
    return countDelta
  }
  return compareDisplayName(a.label, b.label) || a.id.localeCompare(b.id)
}

/** Keep selected rows undoable across search mismatches; rank the rest by popularity or registry order without capping the virtualized list. */
export function rankPaletteFilterOptions({
  options,
  selectedIds,
  query,
  rankMode
}: {
  options: readonly PaletteFilterOption[]
  selectedIds: ReadonlySet<string>
  /** Already trimmed + lowercased. */
  query: string
  rankMode: FilterOptionRankMode
}): RankedPaletteFilterOptions {
  const searchWords = toSearchWords(query)
  const selected: PaletteFilterOption[] = []
  const unselected: PaletteFilterOption[] = []
  for (const option of options) {
    const isSelected = selectedIds.has(option.id)
    // Selected rows must stay reachable for unchecking even when they miss the query.
    if (
      !isSelected &&
      searchWords.length > 0 &&
      !searchWords.every((word) => includesComposedSearchText(option.searchText, word))
    ) {
      continue
    }
    if (isSelected) {
      selected.push(option)
    } else {
      unselected.push(option)
    }
  }

  if (rankMode === 'popularity') {
    selected.sort(compareByPopularity)
    unselected.sort(compareByPopularity)
  }

  const selectedCollapsed = selected.length > FILTER_OPTION_MAX_PINNED_SELECTED
  return {
    ordered: selectedCollapsed || selected.length === 0 ? unselected : [...selected, ...unselected],
    selectedCount: selected.length,
    unselectedCount: unselected.length,
    unselectedIds: unselected.map((option) => option.id),
    selectedCollapsed
  }
}
