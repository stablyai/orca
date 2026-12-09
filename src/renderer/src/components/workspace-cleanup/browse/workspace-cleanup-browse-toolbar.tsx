import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkspaceCleanupBrowseController } from './use-workspace-cleanup-browse-state'
import type { WorkspaceCleanupFacetRows } from './use-workspace-cleanup-facet-rows'
import { listActiveWorkspaceCleanupFacetGroups } from './workspace-cleanup-active-facets'
import { WorkspaceCleanupEmptyState } from '../dialog/workspace-cleanup-dialog-notices'
import { WorkspaceCleanupFilterBar } from './workspace-cleanup-filter-bar'
import type { WorkspaceSpaceScanProgress } from '../../../../../shared/workspace-disk-space/workspace-space-types'

export function WorkspaceCleanupBrowseToolbar({
  scopeTabs,
  browse,
  facetRows,
  facetPanelOpen,
  onFacetPanelOpenChange,
  spaceScanning,
  spaceProgress,
  gitPendingCount,
  gitCheckedTotal,
  onRunSpaceScan
}: {
  scopeTabs?: React.ReactNode
  browse: WorkspaceCleanupBrowseController
  facetRows: WorkspaceCleanupFacetRows
  facetPanelOpen: boolean
  onFacetPanelOpenChange: (open: boolean) => void
  spaceScanning: boolean
  spaceProgress: WorkspaceSpaceScanProgress | null
  gitPendingCount: number
  gitCheckedTotal: number
  onRunSpaceScan: () => void
}): React.JSX.Element {
  const t = useTranslate()
  // Filter-group comparisons must ignore keystroke/stream rerenders until filters themselves change.
  const activeFacetGroupCount = React.useMemo(
    () => listActiveWorkspaceCleanupFacetGroups(browse.filters).length,
    [browse.filters]
  )
  const activeFilters = browse.filters.query.trim().length > 0 || activeFacetGroupCount > 0
  return (
    <>
      <WorkspaceCleanupFilterBar
        scopeTabs={scopeTabs}
        facetProps={{
          filters: browse.filters,
          counts: facetRows.facetCounts,
          totalCount: facetRows.totalCount,
          options: facetRows.options,
          onPatch: browse.patchFilters
        }}
        facetPanelOpen={facetPanelOpen}
        onFacetPanelOpenChange={onFacetPanelOpenChange}
        matchedCount={facetRows.matchedCount}
        hasActiveFilters={activeFilters}
        gitEvidence={{ pendingCount: gitPendingCount, totalCount: gitCheckedTotal }}
        sizeScan={
          spaceScanning || facetRows.unmeasuredSizeCount > 0
            ? {
                scanning: spaceScanning,
                scannedCount: spaceProgress?.scannedWorktreeCount ?? 0,
                totalCount: spaceProgress?.totalWorktreeCount ?? 0,
                onRun: onRunSpaceScan
              }
            : null
        }
        sort={browse.sort}
        onToggleSortField={browse.toggleSortField}
        onQueryChange={(query) => browse.patchFilters('query', query)}
        onClearFilters={browse.clearFilters}
        onClearAppliedFilter={(filter) => browse.replaceFilters(filter.clear)}
      />
      {browse.sort.field === 'size' && facetRows.measuredSizeCount === 0 && !spaceScanning ? (
        <WorkspaceCleanupEmptyState
          title={t(
            'components.workspace.cleanup.browse.noSizes',
            'No workspace sizes measured yet.'
          )}
          description={t(
            'components.workspace.cleanup.browse.noSizesDescription',
            'Sizes appear after disk usage has been measured.'
          )}
        />
      ) : null}
    </>
  )
}
