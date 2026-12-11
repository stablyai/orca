import React, { useId } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { WorkspaceCleanupSortState } from '../../../../../shared/workspace-cleanup/workspace-cleanup-filter-model'
import { getWorkspaceCleanupSortFieldLabel } from '../browse/workspace-cleanup-facet-labels'

function formatSortIndicator(sort: WorkspaceCleanupSortState, t: Translate): string {
  if (sort.field === 'last-activity') {
    return sort.direction === 'asc'
      ? t('components.workspace.cleanup.browse.sortedByOldestActivity', 'Sorted by oldest activity')
      : t('components.workspace.cleanup.browse.sortedByRecentActivity', 'Sorted by recent activity')
  }
  return t('components.workspace.cleanup.browse.sortedBy', 'Sorted by {{field}}', {
    field: getWorkspaceCleanupSortFieldLabel(sort.field, t).toLowerCase()
  })
}

/** List sub-header for the open tab: select-all on the left, sort indicator on the right. */
export function WorkspaceCleanupSelectAllBar({
  selectableCount,
  selectedBulkCount,
  selectedDisplayedCount,
  sort,
  onToggle
}: {
  /** Rows select-all can add in the open tab. */
  selectableCount: number
  /** Ticked rows among those. */
  selectedBulkCount: number
  /** Every ticked row shown in the open tab, including ones select-all would skip. */
  selectedDisplayedCount: number
  sort?: WorkspaceCleanupSortState
  onToggle: (selectAll: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const allSelected = selectableCount > 0 && selectedBulkCount >= selectableCount
  const anyChecked = selectedDisplayedCount > 0
  const mixed = anyChecked && !allSelected
  const label =
    selectedBulkCount > 0
      ? t('components.workspace.cleanup.selectAll.partial', '{{selected}} of {{total}} selected', {
          selected: selectedBulkCount,
          total: selectableCount
        })
      : t('components.workspace.cleanup.selectAll.all', 'Select all {{count}}', {
          count: selectableCount
        })
  return (
    <div className="flex h-9 items-center justify-between gap-3 border-b border-border/60 bg-muted/20 px-4 text-xs text-muted-foreground">
      <div className="flex min-w-0 items-center gap-2.5">
        <Checkbox
          id={id}
          checked={mixed ? 'indeterminate' : allSelected}
          disabled={selectableCount === 0 && !anyChecked}
          // A checked or mixed box clears what is ticked here; an empty one selects all.
          onCheckedChange={() => onToggle(!anyChecked)}
        />
        <label htmlFor={id} className="min-w-0 cursor-pointer truncate font-medium tabular-nums">
          {label}
        </label>
      </div>
      {sort ? <span className="shrink-0 truncate">{formatSortIndicator(sort, t)}</span> : null}
    </div>
  )
}
