import React, { useCallback, useMemo } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { openPullRequestTab } from '@/lib/source-control/review/pull-request-tab'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { getFolderWorkspaceChildWorktrees } from '../../../../../../shared/folder-workspace-child-worktrees'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type {
  PRCheckDetail,
  PRCheckRunDetails
} from '../../../../../../shared/github/checks/check-types'
import { FolderWorkspacePrChecksRow } from '../../hosted-review/folder-checks/FolderWorkspacePrChecksRow'
import { useParentPrChecks } from '../../hosted-review/folder-checks/use-parent-pr-checks'
import type { ParentPrChecksRow } from '../../hosted-review/folder-checks/parent-pr-checks-row-types'

const NO_WORKTREES: readonly Worktree[] = []
const LINEAGE_FIELDS = [
  'worktreesByRepo',
  'worktreeLineageById',
  'crossStoreLineageByStoreKey',
  'ownLineageInstallationId',
  'removedRuntimeEnvironmentIds',
  'workspaceLineageByChildKey',
  'folderWorkspaces'
] as const

/** The current worktree's lineage children with a PR, with their checks; hidden without children. */
export function ChildWorktreeChecks({
  worktree,
  isPanelVisible
}: {
  worktree: Worktree | null
  isPanelVisible: boolean
}): React.JSX.Element | null {
  const statuses = useRuntimeStatusByEnvironmentId()
  const selectChildren = useCallback(
    (state: Pick<AppState, (typeof LINEAGE_FIELDS)[number]>) =>
      selectSidebarChildrenByParentIdentity(state, statuses),
    [statuses]
  )
  const childrenByParentIdentity = useAppStoreFields(LINEAGE_FIELDS, selectChildren)
  const children = useMemo(
    () =>
      worktree
        ? getFolderWorkspaceChildWorktrees(
            getWorktreeHostIdentity(worktree),
            childrenByParentIdentity
          ).childWorktrees
        : NO_WORKTREES,
    [worktree, childrenByParentIdentity]
  )
  const checks = useParentPrChecks({ worktrees: children, active: isPanelVisible })
  if (children.length === 0) {
    return null
  }
  return (
    <ChildWorktreeChecksView
      rows={checks.projection.rows.filter((row) => row.reviewLabel !== null)}
      noPrCount={checks.projection.summary.noPr}
      expandedRowIds={checks.expandedRowIds}
      isRefreshing={checks.isRefreshing}
      onToggle={checks.toggleRowExpanded}
      onRefresh={checks.refresh}
      onOpenTab={(row) => openPullRequestTab(row.worktree.id)}
      onLoadCheckDetails={checks.loadCheckDetails}
    />
  )
}

export function ChildWorktreeChecksView({
  rows,
  noPrCount,
  expandedRowIds,
  isRefreshing,
  onToggle,
  onRefresh,
  onOpenTab,
  onLoadCheckDetails
}: {
  rows: readonly ParentPrChecksRow[]
  noPrCount: number
  expandedRowIds: ReadonlySet<string>
  isRefreshing: boolean
  onToggle: (rowId: string) => void
  onRefresh: () => void
  onOpenTab: (row: ParentPrChecksRow) => void
  onLoadCheckDetails: (
    row: ParentPrChecksRow,
    check: PRCheckDetail
  ) => Promise<PRCheckRunDetails | null>
}): React.JSX.Element {
  const t = useTranslate()
  const refreshLabel = t('checksPanel.childWorktrees.refresh', 'Refresh child worktree checks')
  return (
    <div className="border-t border-border px-2 py-2">
      <div className="flex items-center gap-2 px-2 pb-1">
        <div className="min-w-0 flex-1 truncate text-[11px] font-medium text-muted-foreground">
          {t('checksPanel.childWorktrees.title', 'Child worktrees')}
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={onRefresh}
              disabled={isRefreshing}
              aria-label={refreshLabel}
            >
              <RefreshCw className={cn('size-3.5', isRefreshing && 'animate-spin')} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{refreshLabel}</TooltipContent>
        </Tooltip>
      </div>
      <div className="space-y-1">
        {rows.map((row) => (
          <FolderWorkspacePrChecksRow
            key={row.id}
            row={row}
            expanded={expandedRowIds.has(row.id)}
            onToggle={() => onToggle(row.id)}
            onOpenReviewTab={() => onOpenTab(row)}
            onLoadCheckDetails={(check) => onLoadCheckDetails(row, check)}
          />
        ))}
      </div>
      {noPrCount > 0 ? (
        <div className="px-2 pt-1 text-[11px] text-muted-foreground">
          {t('checksPanel.childWorktrees.noPr', '{{count}} without a PR', { count: noPrCount })}
        </div>
      ) : null}
    </div>
  )
}
