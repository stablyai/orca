import React from 'react'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import WorktreeList from '../worktree-list/listing/WorktreeList'
import { SidebarProjectsListSlot } from '../SidebarBotsSplit'

/** Scoped sidebar body for popped-out project, workspace, and tab windows (rows only, no header or app chrome). */
export function ScopedWindowSidebarList({
  projectRepoId,
  worktreeScrollOffsetRef,
  worktreeScrollAnchorRef,
  workspaceBoardOpen,
  onWorktreeCardClick,
  onWorkspaceBoardDragPreviewStart,
  onWorkspaceBoardDragPreviewCommit,
  onWorkspaceBoardDragPreviewCancel,
  projectsCollapseTarget
}: {
  projectRepoId?: string
  worktreeScrollOffsetRef: React.RefObject<number>
  worktreeScrollAnchorRef: React.RefObject<VirtualizedScrollAnchor>
  workspaceBoardOpen: boolean
  onWorktreeCardClick: () => void
  onWorkspaceBoardDragPreviewStart: () => void
  onWorkspaceBoardDragPreviewCommit: () => void
  onWorkspaceBoardDragPreviewCancel: () => void
  projectsCollapseTarget: HTMLDivElement | null
}): React.JSX.Element {
  return (
    <div
      data-scoped-window-sidebar=""
      data-project-window-repo-id={projectRepoId}
      className="flex min-h-0 flex-1 flex-col pt-1"
    >
      <SidebarProjectsListSlot botsShown={false} collapsed={false}>
        <WorktreeList
          scrollOffsetRef={worktreeScrollOffsetRef}
          scrollAnchorRef={worktreeScrollAnchorRef}
          workspaceBoardOpen={workspaceBoardOpen}
          onWorktreeCardClick={onWorktreeCardClick}
          onWorkspaceBoardDragPreviewStart={onWorkspaceBoardDragPreviewStart}
          onWorkspaceBoardDragPreviewCommit={onWorkspaceBoardDragPreviewCommit}
          onWorkspaceBoardDragPreviewCancel={onWorkspaceBoardDragPreviewCancel}
          projectsCollapseTarget={projectsCollapseTarget}
        />
      </SidebarProjectsListSlot>
    </div>
  )
}
