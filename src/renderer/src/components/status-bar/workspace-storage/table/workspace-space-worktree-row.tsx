import { TooltipLabel } from '@/components/ui/tooltip'
import { AlertTriangle, GitBranch, Server, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { WorkspaceSpaceWorktree } from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { cn } from '@/lib/class-names'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '../../../ui/context-menu'
import {
  isPortaledRowMenuClick,
  isRowActivationKey
} from '@/lib/list-interaction/list-row-interaction'
import { HoverCard, HoverCardTrigger } from '../../../ui/hover-card'
import {
  getWorkspaceSpaceBranchLabel,
  getWorkspaceSpaceScanDateTimeLabel
} from '../workspace-space-format'
import { formatBytes } from '../../../../../../shared/text/format-bytes'
import { isWorkspaceSpaceRowReadyToDelete } from '../manager/workspace-space-presentation'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { WorkspaceDecisionDetails } from '../decisions/workspace-space-decision-details'
import type {
  WorkspaceGitRefreshState,
  WorkspaceSpaceDeleteState
} from '../manager/workspace-space-manager-state-types'
import { CheckButton } from './workspace-space-selection-controls'
import { WorkspaceDecisionHoverCard } from '../decisions/workspace-space-decision-hover-card'
import { WorkspaceSpaceStatusBadge } from '../decisions/workspace-space-status-badge'
import { describeWorktreeDeleteError } from '../../../sidebar/workspace-actions/deletion/worktree-delete-error-display'
import { formatShortTimeAgo } from '@/lib/time-format/short-time-ago'
import { WorkspaceSpaceChanges } from './workspace-space-changes'
import { WORKSPACE_SPACE_TABLE_GRID_CLASS } from './workspace-space-table-layout'
import {
  WorkspaceSpaceWorktreeActions,
  WorkspaceSpaceWorktreeMenuItems
} from './workspace-space-worktree-actions'

export function WorkspaceSpaceWorktreeRow({
  worktree,
  selected,
  inspected,
  decisionDetails,
  changedFiles,
  gitRefreshState,
  deleteState,
  onToggleSelected,
  onInspect,
  onOpenWorkspace,
  onDelete,
  onForceDelete
}: {
  worktree: WorkspaceSpaceWorktree
  selected: boolean
  inspected: boolean
  decisionDetails: WorkspaceDecisionDetails
  changedFiles?: readonly GitStatusEntry[]
  gitRefreshState?: WorkspaceGitRefreshState
  deleteState?: WorkspaceSpaceDeleteState
  onToggleSelected: () => void
  onInspect: () => void
  onOpenWorkspace: () => void
  onDelete: () => void
  onForceDelete: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [contextMenuOpen, setContextMenuOpen] = useState(false)
  const [hoverOpen, setHoverOpen] = useState(false)
  const isDeleting = deleteState?.isDeleting ?? false
  const deleteError = deleteState?.error ? describeWorktreeDeleteError(deleteState.error, t) : null
  const canForceDelete = deleteState?.canForceDelete ?? false
  const canSelect = isWorkspaceSpaceRowReadyToDelete(worktree, decisionDetails) && !isDeleting
  const canDelete =
    worktree.canDelete &&
    !worktree.isMainWorktree &&
    worktree.status === 'ok' &&
    decisionDetails.canOpenWorkspace &&
    !isDeleting
  const handleForceDelete = (event: React.MouseEvent<HTMLButtonElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    onForceDelete()
  }
  const row = (
    <div
      role="button"
      tabIndex={0}
      aria-busy={isDeleting}
      data-current={inspected ? 'true' : undefined}
      onClick={(event) => {
        if (!isPortaledRowMenuClick(event)) {
          onInspect()
        }
      }}
      onKeyDown={(event) => {
        if (!isRowActivationKey(event)) {
          return
        }
        event.preventDefault()
        onInspect()
      }}
      className={cn(
        WORKSPACE_SPACE_TABLE_GRID_CLASS,
        'w-full cursor-pointer items-center border-b border-border/45 px-3 py-1 text-left text-xs transition-colors last:border-b-0 hover:bg-accent/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        inspected && 'bg-accent/55',
        isDeleting && 'cursor-wait opacity-50 grayscale hover:bg-transparent'
      )}
    >
      <CheckButton
        checked={canSelect && selected}
        disabled={!canSelect}
        label={t(
          'auto.components.status.bar.WorkspaceSpaceManagerPanel.0d1c78d749',
          'Select {{value0}}',
          { value0: worktree.displayName }
        )}
        onClick={onToggleSelected}
      />

      <TooltipLabel label={worktree.path}>
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate font-medium">{worktree.displayName}</span>
          {worktree.isRemote ? (
            <Server className="size-3.5 shrink-0 text-muted-foreground" />
          ) : null}
          {worktree.isSparse ? (
            <Badge variant="outline">
              {t('auto.components.status.bar.WorkspaceSpaceManagerPanel.9155381019', 'Sparse')}
            </Badge>
          ) : null}
          <GitBranch className="size-3 shrink-0 text-muted-foreground" />
          <span className="max-w-24 shrink-0 truncate text-muted-foreground">
            {getWorkspaceSpaceBranchLabel(worktree, t)}
          </span>
          {deleteError ? (
            <div className="flex min-w-0 items-center gap-1 text-destructive">
              <AlertTriangle className="size-3 shrink-0" />
              <TooltipLabel label={deleteError}>
                <span className="min-w-0 truncate">{deleteError}</span>
              </TooltipLabel>
              {canForceDelete ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="xs"
                  onClick={handleForceDelete}
                  className="h-6 shrink-0"
                >
                  <Trash2 className="size-3" />
                  {t('auto.components.status.bar.WorkspaceSpaceManagerPanel.a998501630', 'Force')}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </TooltipLabel>

      <TooltipLabel label={worktree.repoPath}>
        <div className="min-w-0 truncate">{worktree.repoDisplayName}</div>
      </TooltipLabel>

      <TooltipLabel
        label={
          worktree.lastActivityAt > 0
            ? getWorkspaceSpaceScanDateTimeLabel(worktree.lastActivityAt, intlLocale)
            : undefined
        }
      >
        <div className="truncate text-right tabular-nums text-muted-foreground">
          {worktree.lastActivityAt > 0 ? formatShortTimeAgo(worktree.lastActivityAt) : '—'}
        </div>
      </TooltipLabel>

      <div className="truncate text-right font-medium tabular-nums">
        {worktree.status === 'ok' ? formatBytes(worktree.sizeBytes) : '—'}
      </div>

      <div className="flex items-center justify-end gap-1">
        {!isDeleting && !deleteState?.error && changedFiles && changedFiles.length > 0 ? (
          <WorkspaceSpaceChanges
            worktree={worktree}
            entries={changedFiles}
            canOpen={decisionDetails.canOpenWorkspace}
          />
        ) : (
          <HoverCard
            open={!contextMenuOpen && hoverOpen}
            onOpenChange={(open) => setHoverOpen(!contextMenuOpen && open)}
            openDelay={250}
            closeDelay={120}
          >
            <HoverCardTrigger asChild>
              <span
                className="inline-flex"
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <WorkspaceSpaceStatusBadge
                  worktree={worktree}
                  decisionDetails={decisionDetails}
                  deleteState={deleteState}
                />
              </span>
            </HoverCardTrigger>
            <WorkspaceDecisionHoverCard
              worktree={worktree}
              details={decisionDetails}
              gitRefreshState={gitRefreshState}
              onOpenWorkspace={onOpenWorkspace}
            />
          </HoverCard>
        )}
      </div>
      <div className="flex justify-end">
        <WorkspaceSpaceWorktreeActions
          worktree={worktree}
          canDelete={canDelete}
          canOpenWorkspace={decisionDetails.canOpenWorkspace}
          isDeleting={isDeleting}
          onDelete={onDelete}
        />
      </div>
    </div>
  )

  return (
    <ContextMenu
      onOpenChange={(open) => {
        setContextMenuOpen(open)
        if (open) {
          setHoverOpen(false)
        }
      }}
    >
      <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
      <ContextMenuContent>
        <WorkspaceSpaceWorktreeMenuItems
          context
          worktree={worktree}
          canDelete={canDelete}
          canOpenWorkspace={decisionDetails.canOpenWorkspace}
          isDeleting={isDeleting}
          onDelete={onDelete}
        />
      </ContextMenuContent>
    </ContextMenu>
  )
}
