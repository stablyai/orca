import React from 'react'
import { Loader2, RotateCcw, Search, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useTranslate } from '@/i18n/use-translate'
import {
  useAppliedWorkspaceCleanupFilters,
  WorkspaceCleanupAppliedFilterChips
} from './workspace-cleanup-applied-filter-chips'
import type { WorkspaceCleanupAppliedFilter } from '../../../../../shared/workspace-cleanup/workspace-cleanup-applied-filters'
import { WorkspaceCleanupGitReviewFacets } from './workspace-cleanup-git-review-facets'
import { WorkspaceCleanupLifecycleFacets } from './workspace-cleanup-lifecycle-facets'
import type { WorkspaceCleanupFacetGroupProps } from './workspace-cleanup-facet-panel-model'
import {
  WorkspaceCleanupSortSection,
  type WorkspaceCleanupSizeScanAction
} from './workspace-cleanup-sort-section'
import type {
  WorkspaceCleanupSortField,
  WorkspaceCleanupSortState
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-filter-model'

export type WorkspaceCleanupGitEvidenceProgress = {
  pendingCount: number
  totalCount: number
}

export function WorkspaceCleanupFilterBar({
  scopeTabs,
  facetProps,
  facetPanelOpen,
  onFacetPanelOpenChange,
  matchedCount,
  hasActiveFilters,
  gitEvidence,
  sizeScan,
  sort,
  onToggleSortField,
  onQueryChange,
  onClearFilters,
  onClearAppliedFilter
}: {
  /** Optional underline scope tabs placed on the left of the unified scope bar. */
  scopeTabs?: React.ReactNode
  facetProps: WorkspaceCleanupFacetGroupProps
  facetPanelOpen: boolean
  onFacetPanelOpenChange: (open: boolean) => void
  matchedCount: number
  hasActiveFilters: boolean
  gitEvidence: WorkspaceCleanupGitEvidenceProgress
  sizeScan: WorkspaceCleanupSizeScanAction | null
  sort: WorkspaceCleanupSortState
  onToggleSortField: (field: WorkspaceCleanupSortField) => void
  onQueryChange: (query: string) => void
  onClearFilters: () => void
  onClearAppliedFilter: (filter: WorkspaceCleanupAppliedFilter) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { filters, totalCount } = facetProps
  const applied = useAppliedWorkspaceCleanupFilters(filters)
  const filtersLabel = t('components.workspace.cleanup.browse.filters', 'Filters')
  const hasChipBar = hasActiveFilters || applied.length > 0
  return (
    <>
      <div className="@container border-b border-border/60">
        <div className="flex flex-col @[680px]:flex-row @[680px]:items-center @[680px]:justify-between @[680px]:gap-x-4 @[680px]:px-4">
          {scopeTabs ? (
            <div className="border-b border-border/60 px-4 @[680px]:border-b-0 @[680px]:px-0">
              {scopeTabs}
            </div>
          ) : null}
          <div className="flex items-center gap-2 px-4 py-1.5 @[680px]:ml-auto @[680px]:px-0">
            <div className="relative min-w-0 flex-1 @[680px]:w-60 @[680px]:flex-none">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={filters.query}
                onChange={(event) => onQueryChange(event.target.value)}
                placeholder={t(
                  'components.workspace.cleanup.browse.searchPlaceholder',
                  'Filter name, repo, host…'
                )}
                aria-label={t(
                  'components.workspace.cleanup.browse.searchLabel',
                  'Search workspaces'
                )}
                density="compact"
                inset="leadingIcon"
                adornment="trailing"
              />
              {/* Filters live inside the search field: both narrow the same list. */}
              <Popover modal={false} open={facetPanelOpen} onOpenChange={onFacetPanelOpenChange}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <PopoverTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={filtersLabel}
                        className="absolute top-1/2 right-0.5 -translate-y-1/2"
                      >
                        <SlidersHorizontal className="size-3.5" />
                      </Button>
                    </PopoverTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={4}>
                    {filtersLabel}
                  </TooltipContent>
                </Tooltip>
                <PopoverContent
                  align="end"
                  sideOffset={6}
                  collisionPadding={24}
                  wheelScroll
                  className="flex h-[min(471px,var(--radix-popover-content-available-height))] w-[320px] flex-col"
                >
                  <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
                    <span className="text-2xs text-muted-foreground">
                      {t(
                        'components.workspace.cleanup.browse.showingCount',
                        'Showing {{value0}} of {{value1}}',
                        { value0: matchedCount, value1: totalCount }
                      )}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!hasActiveFilters}
                      onClick={onClearFilters}
                    >
                      <RotateCcw className="size-3.5" />
                      {t('components.workspace.cleanup.browse.clearFilters', 'Clear filters')}
                    </Button>
                  </div>
                  <ScrollArea className="min-h-0 flex-1">
                    <WorkspaceCleanupSortSection
                      sort={sort}
                      sizeScan={sizeScan}
                      onToggleSortField={onToggleSortField}
                    />
                    <WorkspaceCleanupLifecycleFacets {...facetProps} />
                    <WorkspaceCleanupGitReviewFacets {...facetProps} />
                  </ScrollArea>
                </PopoverContent>
              </Popover>
            </div>
            {gitEvidence.pendingCount > 0 ? (
              <GitCheckIndicator pendingCount={gitEvidence.pendingCount} />
            ) : null}
          </div>
        </div>
      </div>

      {/* Why out here and not only in the popover: a filter narrowing the list must be
          clearable without first discovering which panel it lives in. */}
      {hasChipBar ? (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border/60 bg-muted/20 px-4 py-1.5">
          <WorkspaceCleanupAppliedFilterChips applied={applied} onClear={onClearAppliedFilter} />
          {hasActiveFilters ? (
            <Button
              variant="ghost-muted"
              size="xs"
              className="ml-auto shrink-0"
              onClick={onClearFilters}
            >
              <RotateCcw className="size-3" />
              {t('components.workspace.cleanup.browse.clearFilters', 'Clear filters')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

function GitCheckIndicator({ pendingCount }: { pendingCount: number }): React.JSX.Element {
  const t = useTranslate()
  const label = t(
    'components.workspace.cleanup.browse.checkingGit',
    'Checking git status: {{value0}} left',
    { value0: pendingCount }
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="status" aria-label={label} className="flex shrink-0 text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
