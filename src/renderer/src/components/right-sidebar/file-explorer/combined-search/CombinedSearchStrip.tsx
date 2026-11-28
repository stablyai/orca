import type React from 'react'
import { SearchFilters } from '../content-search/SearchFilters'
import { SearchQueryRow } from '../content-search/SearchQueryRow'
import { useSearchFiltersDisclosure } from '../content-search/use-search-filters-disclosure'
import type { CombinedSearchFieldState, CombinedSearchFilters } from './combined-search-types'

export function CombinedSearchStrip({
  inputRef,
  field,
  filters,
  worktreeId,
  scopeLabel
}: {
  inputRef: React.RefObject<HTMLInputElement | null>
  field: CombinedSearchFieldState
  filters: CombinedSearchFilters
  worktreeId: string | null
  scopeLabel?: string
}): React.JSX.Element {
  const disclosure = useSearchFiltersDisclosure(
    worktreeId,
    filters.includePattern,
    filters.excludePattern
  )

  return (
    <div
      className="border-b border-border px-2 py-2"
      data-ignore-file-explorer-keys="true"
      onBlur={(event) => {
        const next = event.relatedTarget
        if (!(next instanceof Node && event.currentTarget.contains(next))) {
          field.onLeave()
        }
      }}
    >
      <SearchQueryRow
        {...disclosure.queryRow}
        inputRef={inputRef}
        query={field.query}
        loading={field.loading}
        caseSensitive={field.caseSensitive}
        wholeWord={field.wholeWord}
        useRegex={field.useRegex}
        activeDescendantId={field.activeDescendantId}
        scopeLabel={scopeLabel}
        onQueryChange={(event) => field.onQueryChange(event.currentTarget.value)}
        onKeyDown={field.onKeyDown}
        onClearSearch={field.onClear}
        onToggleCaseSensitive={field.onToggleCaseSensitive}
        onToggleWholeWord={field.onToggleWholeWord}
        onToggleRegex={field.onToggleRegex}
      />
      <SearchFilters {...filters} {...disclosure.filters} />
    </div>
  )
}
