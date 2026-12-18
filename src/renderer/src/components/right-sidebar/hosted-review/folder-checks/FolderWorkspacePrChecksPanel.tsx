import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useMemo } from 'react'
import { RefreshCw } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getAttachedWorktreesForFolderWorkspace } from '../../folder-workspaces/folder-workspace-attached-worktrees'
import { FolderWorkspacePrChecksRow } from './FolderWorkspacePrChecksRow'
import { useParentPrChecks } from './use-parent-pr-checks'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { FolderWorkspaceEmptyState } from '../../folder-workspaces/folder-workspace-empty-state'

type FolderWorkspacePrChecksPanelProps = {
  isVisible?: boolean
}

export default function FolderWorkspacePrChecksPanel({
  isVisible = true
}: FolderWorkspacePrChecksPanelProps): React.JSX.Element {
  const t = useTranslate()
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const activeWorkspaceKey = useAppStoreKey('activeWorkspaceKey')
  const folderWorkspaces = useAppStore((s) => selectFolderWorkspaces(s))
  const childrenByParentIdentity = useAppStoreWithHostStatuses(
    selectSidebarChildrenByParentIdentity
  )

  const { folderWorkspace, childWorktrees } = useMemo(
    () =>
      getAttachedWorktreesForFolderWorkspace({
        activeWorkspaceKey,
        activeWorktreeId,
        folderWorkspaces,
        childrenByParentIdentity
      }),
    [activeWorkspaceKey, activeWorktreeId, folderWorkspaces, childrenByParentIdentity]
  )
  const folderWorkspaceId = folderWorkspace?.id ?? null
  const checks = useParentPrChecks({
    worktrees: childWorktrees,
    active: isVisible && folderWorkspaceId !== null
  })
  const { projection, expandedRowIds, isRefreshing, toggleRowExpanded, loadCheckDetails } = checks
  const headerSummary = useMemo(
    () => formatReviewChecksHeaderSummary(projection.summary),
    [projection.summary]
  )

  if (!folderWorkspace) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
        {t(
          'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.unavailable',
          'PR checks are only shown for folder workspaces.'
        )}
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium text-foreground">
              {t(
                'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.reviewChecks',
                'Review checks'
              )}
            </div>
            {headerSummary ? (
              <div className="mt-1 truncate text-xs text-muted-foreground">{headerSummary}</div>
            ) : null}
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={checks.refresh}
                disabled={childWorktrees.length === 0 || isRefreshing}
                aria-label={t(
                  'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.refresh',
                  'Refresh PR checks'
                )}
              >
                <RefreshCw className={cn('size-3.5', isRefreshing && 'animate-spin')} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {t(
                'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.refresh',
                'Refresh PR checks'
              )}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>

      {childWorktrees.length === 0 ? (
        <FolderWorkspaceEmptyState
          folderWorkspace={folderWorkspace}
          title={t(
            'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.emptyTitle',
            'No attached worktrees yet'
          )}
          copy={t(
            'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.emptyCopy',
            'PR checks will appear here after worktrees are attached to this folder workspace.'
          )}
        />
      ) : (
        <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-2 py-2">
          <div className="space-y-1">
            {projection.rows.map((row) => (
              <FolderWorkspacePrChecksRow
                key={row.id}
                row={row}
                expanded={expandedRowIds.has(row.id)}
                onToggle={() => toggleRowExpanded(row.id)}
                onLoadCheckDetails={(check) => loadCheckDetails(row, check)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function formatReviewChecksHeaderSummary(
  summary: {
    attached: number
    failing: number
    pending: number
    passing: number
  },
  t: Translate = translate
): string | null {
  if (summary.attached === 0) {
    return null
  }
  const worktreeCount = formatWorktreeCount(summary.attached, t)
  const attentionParts = [
    summary.failing > 0 ? formatFailingCount(summary.failing, t) : null,
    summary.pending > 0 ? formatPendingCount(summary.pending, t) : null
  ].filter((part): part is string => part !== null)

  if (attentionParts.length > 0) {
    return [...attentionParts, worktreeCount].join(' · ')
  }
  if (summary.passing === summary.attached) {
    return [
      worktreeCount,
      t(
        'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.allChecksPassing',
        'all checks passing'
      )
    ].join(' · ')
  }
  return worktreeCount
}

function formatWorktreeCount(count: number, t: Translate = translate): string {
  return t(
    'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.worktreeCountLabel',
    '{{count}} worktrees',
    { count, defaultValue_one: '{{count}} worktree' }
  )
}

function formatFailingCount(count: number, t: Translate = translate): string {
  return t(
    'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.failingCountLabel',
    '{{count}} failing',
    { count, defaultValue_one: '{{count}} failing' }
  )
}

function formatPendingCount(count: number, t: Translate = translate): string {
  return t(
    'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.pendingCountLabel',
    '{{count}} pending',
    { count, defaultValue_one: '{{count}} pending' }
  )
}
