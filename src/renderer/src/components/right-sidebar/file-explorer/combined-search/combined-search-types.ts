import type React from 'react'
import type { SearchFiltersProps } from '../content-search/SearchFilters'
import type { CombinedSearchAnnouncement } from './combined-search-announcement'
import type { CombinedSearchRow, CombinedSearchRowModel } from './combined-search-rows'

export type CombinedSearchFilters = Omit<SearchFiltersProps, 'open' | 'regionId'>

export type CombinedSearchFieldState = {
  query: string
  loading: boolean
  caseSensitive: boolean
  wholeWord: boolean
  useRegex: boolean
  activeDescendantId: string | undefined
  /** This instance's listbox id for aria-controls; absent in fixtures using the default. */
  listboxId?: string
  /** The popup holds at least one selectable row, so the combobox reports it as open. */
  expanded: boolean
  onQueryChange: (value: string) => void
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void
  onClear: () => void
  /** Focus left the search strip for another part of the app. */
  onLeave: () => void
  /** Runs the text search for the live query (Search text row, Cmd/Ctrl+Enter). */
  onSearchText: () => void
  onToggleCaseSensitive: () => void
  onToggleWholeWord: () => void
  onToggleRegex: () => void
}

export type CombinedSearchResultsState = {
  model: CombinedSearchRowModel
  activeIndex: number
  listboxId: string | undefined
  onActivateRow: (row: CombinedSearchRow, index: number, permanent?: boolean) => void
  announcement: CombinedSearchAnnouncement | null
  /** The search revision and workspace of the render that produced the announcement. */
  announcementRevision: number | undefined
  announcementWorktreeId: string | null
}
