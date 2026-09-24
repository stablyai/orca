import { dropWorkspacesOutsideWindow } from './sidebar-window-drop'
import { getWorktreeReorderDropPoint } from './worktree-lineage-drag-drop'
import {
  getWorkspaceKanbanSidebarDropGroups,
  getWorkspaceKanbanSidebarDropTarget,
  isWorkspaceKanbanSidebarDropPointInBoard,
  resolveWorkspaceKanbanSidebarFullLaneDropIndex
} from '../../workspace-board/drag/workspace-kanban-sidebar-drop'
import { resolveWorkspaceKanbanCardDropCommitTarget } from '../../workspace-board/drag/workspace-kanban-card-pointer-drag-dom'
import { getFullDropIndexForWorktreeDragUnit } from './worktree-drag-units'
import { resolveWorktreeSidebarStatusDropCommitTarget } from './worktree-sidebar-drop-preview'
import { getPointerDropStatusTarget, shouldPreferSidebarStatusDropTarget } from './status-target'
import { getPointerDropTagSection } from './tag-target'
import { TAG_GROUP_PREFIX } from '../../../../../../shared/sidebar-list/sections/tag-groups'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type {
  WorktreeDropCommitContext,
  WorktreeStatusDropAtIndexArgs
} from './drop-commit-context'
import type { WorktreeSidebarStatusDropTarget } from './worktree-sidebar-drop-preview'
import { NO_WORKTREE_SIDEBAR_DROP_TARGET, type WorktreePointerDrag } from './row-state'

type PointerDropCommitArgs = {
  event: PointerEvent
  drag: WorktreePointerDrag
  ctx: WorktreeDropCommitContext
  onWorkspaceBoardDragPreviewCommit: () => void
  onDropWorktreesOnWorkspaceBoard: (args: WorktreeStatusDropAtIndexArgs) => void
}

function commitStatusOrPinDrop(
  args: PointerDropCommitArgs,
  target: WorktreeSidebarStatusDropTarget & { lineageParentIdentity?: string | null },
  dropIndex: number | null
): void {
  const { drag, ctx } = args
  if (target.isPinDrop) {
    ctx.onPinWorktrees(drag.draggedIds)
    return
  }
  if (!target.status) {
    return
  }
  if (dropIndex === null) {
    ctx.onMoveWorktreesToStatus(drag.reorderDraggedIds, target.status)
    return
  }
  ctx.onMoveWorktreesToStatusAtIndex({
    worktreeIds: drag.reorderDraggedIds,
    status: target.status,
    dropIndex,
    groups: ctx.getWorktreeDragGroups()
  })
}

export function commitWorktreePointerDrop(args: PointerDropCommitArgs): void {
  const { event, drag, ctx } = args
  if (
    dropWorkspacesOutsideWindow(event, drag.pickedCopies) ||
    drag.windowOnly ||
    !ctx.refreshWorktreeDragSession()
  ) {
    ctx.clearWorktreeDrag()
    return
  }
  const boardDropTarget = resolveWorkspaceKanbanCardDropCommitTarget({
    currentTarget: getWorkspaceKanbanSidebarDropTarget(event.clientX, event.clientY),
    latestTrackedTarget: drag.latestBoardDropTarget,
    x: event.clientX,
    y: event.clientY
  })
  // Solidify a drag-opened board only on an in-board release so crossing it to detach restores it.
  if (
    isWorkspaceKanbanSidebarDropPointInBoard(event.clientX, event.clientY) ||
    boardDropTarget.isPinDrop ||
    Boolean(boardDropTarget.status)
  ) {
    args.onWorkspaceBoardDragPreviewCommit()
  }
  if (boardDropTarget.isPinDrop) {
    ctx.onPinWorktrees(drag.draggedIds)
  } else if (boardDropTarget.status) {
    args.onDropWorktreesOnWorkspaceBoard({
      worktreeIds: drag.reorderDraggedIds,
      draggedCopies: drag.draggedCopies,
      status: boardDropTarget.status,
      // Board search separates the rendered drop-index space from full-lane membership.
      dropIndex: resolveWorkspaceKanbanSidebarFullLaneDropIndex(
        boardDropTarget.status,
        boardDropTarget.dropIndex
      ),
      groups: getWorkspaceKanbanSidebarDropGroups()
    })
  } else {
    const tagSection = ctx.scrollRef.current
      ? getPointerDropTagSection({
          container: ctx.scrollRef.current,
          x: event.clientX,
          y: event.clientY
        })
      : null
    // Why only across sections: inside its own section a drag keeps reorder and lineage nesting.
    if (tagSection && tagSection !== drag.sourceGroupKey) {
      // Why copies: a bare id repeats across hosts; lineage-expanded copies are not dragged rows.
      const draggedIds = new Set(drag.draggedIds)
      ctx.onTagWorktrees(
        drag.draggedCopies.filter((copy) => draggedIds.has(copy.id)).map(getWorktreeHostIdentity),
        tagSection.slice(TAG_GROUP_PREFIX.length)
      )
      ctx.clearWorktreeDrag()
      return
    }
    const preferredStatusTarget = ctx.getEligibleLineageDropTarget(
      ctx.scrollRef.current
        ? getPointerDropStatusTarget({
            container: ctx.scrollRef.current,
            x: event.clientX,
            y: event.clientY
          })
        : NO_WORKTREE_SIDEBAR_DROP_TARGET,
      drag.pickedCopies
    )
    if (preferredStatusTarget.lineageParentIdentity) {
      ctx.commitWorktreeLineageParentDrop(
        drag.pickedCopies,
        preferredStatusTarget.lineageParentIdentity
      )
      ctx.clearWorktreeDrag()
      return
    }
    if (
      shouldPreferSidebarStatusDropTarget({
        sourceGroupKey: drag.sourceGroupKey,
        target: preferredStatusTarget,
        workspaceStatuses: ctx.workspaceStatuses
      })
    ) {
      const statusDrop = preferredStatusTarget.status
        ? ctx.computeWorktreeStatusDrop({
            pointerY: event.clientY,
            status: preferredStatusTarget.status,
            draggedKeys: drag.reorderDraggedKeys
          })
        : null
      commitStatusOrPinDrop(args, preferredStatusTarget, statusDrop?.dropIndex ?? null)
      ctx.clearWorktreeDrag()
      return
    }
    const drop = ctx.computeWorktreeDrop(event.clientY)
    if (drop) {
      const rawDropPoint = getWorktreeReorderDropPoint(event, drop, ctx.scrollRef.current)
      const dropPoint =
        ctx.captureParentRetention?.(rawDropPoint, drag.pickedCopies, drag.sourceGroupKey) ??
        rawDropPoint
      ctx.onReorderWorktrees({
        groups: ctx.getWorktreeDragGroups(),
        sourceGroupKey: drag.sourceGroupKey,
        draggedKeys: drag.reorderDraggedKeys,
        dropIndex: getFullDropIndexForWorktreeDragUnit({
          groups: ctx.getWorktreeDragUnitGroups(),
          sourceGroupKey: drag.sourceGroupKey,
          dropIndex: drop.dropIndex
        })
      })
      ctx.clearReorderedWorktreeParents({
        draggedIds: drag.draggedIds,
        sourceGroupKey: drag.sourceGroupKey,
        pickedCopies: drag.pickedCopies,
        dropPoint
      })
    } else if (ctx.scrollRef.current) {
      const currentPreview = preferredStatusTarget.status
        ? ctx.computeWorktreeStatusDrop({
            pointerY: event.clientY,
            status: preferredStatusTarget.status,
            draggedKeys: drag.reorderDraggedKeys
          })
        : null
      const { target, preview: statusDrop } = resolveWorktreeSidebarStatusDropCommitTarget({
        currentTarget: preferredStatusTarget,
        currentPreview,
        latestTrackedTarget: drag.latestStatusDropTarget,
        x: event.clientX,
        y: event.clientY
      })
      if (target.lineageParentIdentity) {
        ctx.commitWorktreeLineageParentDrop(drag.pickedCopies, target.lineageParentIdentity)
      } else {
        commitStatusOrPinDrop(args, target, statusDrop?.dropIndex ?? null)
      }
    }
  }
  ctx.clearWorktreeDrag()
}
