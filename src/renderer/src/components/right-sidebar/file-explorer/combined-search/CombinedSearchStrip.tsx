import type React from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { SearchFilters } from '../content-search/SearchFilters'
import { SearchQueryRow } from '../content-search/SearchQueryRow'
import { SearchReplaceRow } from '../content-search/SearchReplaceRow'
import { useSearchFiltersDisclosure } from '../content-search/use-search-filters-disclosure'
import type {
  CombinedSearchFieldState,
  CombinedSearchFilters,
  CombinedSearchReplaceState
} from './combined-search-types'

export function CombinedSearchStrip({
  inputRef,
  field,
  filters,
  replace,
  worktreeId,
  onClose
}: {
  inputRef: React.RefObject<HTMLInputElement | null>
  field: CombinedSearchFieldState
  filters: CombinedSearchFilters
  replace?: CombinedSearchReplaceState | undefined
  worktreeId: string | null
  onClose?: () => void
}): React.JSX.Element {
  const disclosure = useSearchFiltersDisclosure(
    worktreeId,
    filters.includePattern,
    filters.excludePattern
  )
  const toggleLabel = translate(
    'auto.components.right.sidebar.SearchReplace.toggle',
    'Toggle Replace'
  )

  return (
    <div
      className="px-2 pt-0.5 pb-1.5"
      data-ignore-file-explorer-keys="true"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          field.onKeyDown(event)
        }
      }}
      onBlur={(event) => {
        const next = event.relatedTarget
        if (!(next instanceof Node && event.currentTarget.contains(next))) {
          field.onLeave()
        }
      }}
    >
      <div className="flex items-stretch gap-0.5 text-muted-foreground">
        {replace ? (
          // Why: like VS Code, the chevron spans both inputs so it reads as expanding the search box.
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="h-auto w-4 shrink-0"
                aria-label={toggleLabel}
                aria-expanded={replace.replaceVisible}
                onClick={replace.onToggleReplace}
              >
                <ChevronRight
                  className={cn(
                    'size-3.5 transition-transform',
                    replace.replaceVisible && 'rotate-90'
                  )}
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {toggleLabel}
            </TooltipContent>
          </Tooltip>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <SearchQueryRow
            {...disclosure.queryRow}
            inputRef={inputRef}
            query={field.query}
            loading={field.loading}
            caseSensitive={field.caseSensitive}
            wholeWord={field.wholeWord}
            useRegex={field.useRegex}
            activeDescendantId={field.activeDescendantId}
            expanded={field.expanded}
            onQueryChange={(event) => field.onQueryChange(event.currentTarget.value)}
            onKeyDown={field.onKeyDown}
            onClearSearch={field.onClear}
            onCloseSearch={onClose}
            onToggleCaseSensitive={field.onToggleCaseSensitive}
            onToggleWholeWord={field.onToggleWholeWord}
            onToggleRegex={field.onToggleRegex}
          />
          {replace?.replaceVisible ? <SearchReplaceRow {...replace.replaceRowProps} /> : null}
        </div>
      </div>
      <SearchFilters {...filters} {...disclosure.filters} />
    </div>
  )
}
