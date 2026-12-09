import type React from 'react'
import type { SearchFiltersProps } from '../content-search/SearchFilters'
import type { SearchReplaceRowProps } from '../content-search/SearchReplaceRow'
import type { SearchResultsReplaceProps } from './useFileSearchReplace'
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

export type CombinedSearchReplaceState = {
  replaceVisible: boolean
  onToggleReplace: () => void
  replaceRowProps: SearchReplaceRowProps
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
  /** Present while the replace input is shown. */
  replace?: SearchResultsReplaceProps | undefined
}
