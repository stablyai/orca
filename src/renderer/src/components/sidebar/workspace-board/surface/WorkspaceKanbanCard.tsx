import React from 'react'
import { Pin } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorkspaceStatus, Worktree } from '../../../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import WorktreeCard from '../../workspace-card/surface/WorktreeCard'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'

type WorkspaceKanbanCardProps = {
  worktree: Worktree
  // Virtualization breaks DOM-index ordering; drop math needs the full lane position.
  laneIndex: number
  repo: Repo | undefined
  showProjectNameBadge?: boolean
  isActive: boolean
  isSelected: boolean
  selectedWorktrees?: readonly Worktree[]
  nativeDragEnabled?: boolean
  onActivate: () => void
  onSelectionGesture: (event: React.MouseEvent<HTMLElement>, worktreeId: string) => boolean
  onContextMenuSelect: (
    event: React.MouseEvent<HTMLElement>,
    worktree: Worktree
  ) => readonly Worktree[]
  onAssignWorkspaceStatus?: (worktreeKeys: readonly string[], status: WorkspaceStatus) => void
}

function WorkspaceKanbanCard({
  worktree,
  laneIndex,
  repo,
  showProjectNameBadge,
  isActive,
  isSelected,
  selectedWorktrees,
  nativeDragEnabled = true,
  onActivate,
  onSelectionGesture,
  onContextMenuSelect,
  onAssignWorkspaceStatus
}: WorkspaceKanbanCardProps): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const worktreeIdentity = getWorktreeHostIdentity(worktree)
  const contextWorktrees =
    isSelected && selectedWorktrees && selectedWorktrees.length > 0 ? selectedWorktrees : undefined

  return (
    <div
      className="relative rounded-lg data-[workspace-board-card-area-selected=true]:ring-1 data-[workspace-board-card-area-selected=true]:ring-worktree-sidebar-ring/40"
      data-workspace-board-card-id={worktreeIdentity}
      data-workspace-board-worktree-id={worktree.id}
      data-workspace-board-card-index={laneIndex}
      data-workspace-board-card-mode="detailed"
      data-workspace-board-card-selected={isSelected ? 'true' : 'false'}
      data-workspace-board-pointer-draggable={nativeDragEnabled ? undefined : 'true'}
    >
      {worktree.isPinned ? (
        <Badge
          variant="outline"
          className="pointer-events-none absolute right-2 top-1.5 z-10 flex size-4 items-center justify-center rounded-full bg-background/90 p-0 text-muted-foreground"
          aria-label={t('auto.components.sidebar.WorkspaceKanbanCard.cefae8983e', 'Pinned')}
        >
          <Pin className="size-2.5" />
        </Badge>
      ) : null}
      <WorktreeCard
        worktree={worktree}
        repo={repo}
        showProjectNameBadge={showProjectNameBadge}
        ungroupedProjectName={repo?.displayName}
        isActive={isActive}
        isMultiSelected={isSelected}
        selectedWorktrees={contextWorktrees}
        nativeDragEnabled={nativeDragEnabled}
        onActivate={onActivate}
        onSelectionGesture={(event) => onSelectionGesture(event, worktreeIdentity)}
        onContextMenuSelect={(event) => onContextMenuSelect(event, worktree)}
        onAssignWorkspaceStatus={onAssignWorkspaceStatus}
      />
    </div>
  )
}

export default React.memo(WorkspaceKanbanCard)
