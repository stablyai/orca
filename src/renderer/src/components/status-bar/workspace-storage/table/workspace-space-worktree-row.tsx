import { AlertTriangle, Folder, GitBranch, Server, Trash2 } from 'lucide-react'
import { useState, useEffect, useEffectEvent } from 'react'
import type { WorkspaceSpaceWorktree } from '#shared/workspace-disk-space/workspace-space-types'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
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
import { formatBytes } from '#shared/text/format-bytes'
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
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { WorkspaceSpaceChanges } from './workspace-space-changes'
import { WORKSPACE_SPACE_TABLE_GRID_CLASS } from './workspace-space-table-layout'
import {
  WorkspaceSpaceWorktreeActions,
  WorkspaceSpaceWorktreeMenuItems
} from './workspace-space-worktree-actions'

function canDeleteWorkspaceSpaceRow(
  worktree: WorkspaceSpaceWorktree,
  decisionDetails: WorkspaceDecisionDetails
): boolean {
  return (
    worktree.canDelete &&
    !worktree.isMainWorktree &&
    worktree.status === 'ok' &&
    decisionDetails.canOpenWorkspace
  )
}

/** The workspace's name and branch, and why deleting it failed. */
function WorkspaceNameCell({
  worktree,
  inspectedBranch,
  deleteError,
  canForceDelete,
  onForceDelete
}: {
  worktree: WorkspaceSpaceWorktree
  inspectedBranch: string | undefined
  deleteError: string | null
  canForceDelete: boolean
  onForceDelete: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const BranchIcon = worktree.isFolder ? Folder : GitBranch
  const handleForceDelete = (event: React.MouseEvent<HTMLButtonElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    onForceDelete()
  }
  return (
    <div className="flex min-w-0 items-center gap-1.5" title={worktree.path}>
      <span className="min-w-0 truncate font-medium">{worktree.displayName}</span>
      {worktree.isRemote ? <Server className="size-3.5 shrink-0 text-muted-foreground" /> : null}
      {worktree.isSparse ? (
        <Badge variant="outline">
          {t('auto.components.status.bar.WorkspaceSpaceManagerPanel.9155381019', 'Sparse')}
        </Badge>
      ) : null}
      <BranchIcon className="size-3 shrink-0 text-muted-foreground" />
      <span className="max-w-24 shrink-0 truncate text-muted-foreground">
        {getWorkspaceSpaceBranchLabel(worktree, t, inspectedBranch)}
      </span>
      {deleteError ? (
        <div className="flex min-w-0 items-center gap-1 text-destructive">
          <AlertTriangle className="size-3 shrink-0" />
          <span className="min-w-0 truncate" title={deleteError}>
            {deleteError}
          </span>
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
  )
}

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
  onInspectGitStatus,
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
  onInspectGitStatus: (open: boolean) => void
  onOpenWorkspace: () => void
  onDelete: () => void
  onForceDelete: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [contextMenuOpen, setContextMenuOpen] = useState(false)
  const [hoverOpen, setHoverOpen] = useState(false)
  const inspectStatus = useEffectEvent(() => {
    if (!worktree.isMainWorktree && !gitRefreshState?.error) {
      return
    }
    onInspectGitStatus(true)
    return () => onInspectGitStatus(false)
  })
  const inspectable = worktree.status === 'ok' && !worktree.isFolder
  const folderOwner = decisionDetails.hasFolderOwner
  useEffect(() => {
    return inspectable && !folderOwner && hoverOpen && !contextMenuOpen
      ? inspectStatus()
      : undefined
  }, [contextMenuOpen, hoverOpen, inspectable, folderOwner])
  const fileCount = decisionDetails.changedFileCount
  const isDeleting = deleteState?.isDeleting ?? false
  const deleteError = deleteState?.error
    ? describeWorktreeDeleteError(deleteState.error, t, deleteState.forceDeleteReason)
    : null
  const canSelect = isWorkspaceSpaceRowReadyToDelete(worktree, decisionDetails) && !isDeleting
  const canDelete = canDeleteWorkspaceSpaceRow(worktree, decisionDetails) && !isDeleting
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

      <WorkspaceNameCell
        worktree={worktree}
        inspectedBranch={decisionDetails.inspectedBranch}
        deleteError={deleteError}
        canForceDelete={deleteState?.canForceDelete ?? false}
        onForceDelete={onForceDelete}
      />

      <div className="min-w-0 truncate" title={worktree.repoPath}>
        {worktree.repoDisplayName}
      </div>

      <div
        className="truncate text-right tabular-nums text-muted-foreground"
        title={
          worktree.lastActivityAt > 0
            ? getWorkspaceSpaceScanDateTimeLabel(worktree.lastActivityAt, intlLocale)
            : undefined
        }
      >
        {worktree.lastActivityAt > 0
          ? formatUiShortTimeAgo(worktree.lastActivityAt, intlLocale)
          : '—'}
      </div>

      <div className="truncate text-right font-medium tabular-nums">
        {worktree.status === 'ok' ? formatBytes(worktree.sizeBytes) : '—'}
      </div>

      <div className="flex items-center justify-end gap-1">
        {!hoverOpen && !isDeleting && !deleteState?.error && changedFiles && fileCount ? (
          <WorkspaceSpaceChanges
            worktree={worktree}
            entries={changedFiles}
            fileCount={fileCount}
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
              gitRefreshState={folderOwner ? undefined : gitRefreshState}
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
