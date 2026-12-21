import { classifyWindowDropRelease } from '@/lib/workspace/ownership/window-drop'
import type React from 'react'
import type { WorkspaceStatus } from '../../../../../../shared/worktree/types'
import {
  clearWorkspaceKanbanSidebarDropTargetVisual,
  hasWorkspaceKanbanSidebarDropBoard,
  updateWorkspaceKanbanSidebarDropTargetVisual
} from '../../workspace-board/drag/workspace-kanban-sidebar-drop'
import { uniqueDraggedKeys } from './dragged-worktree-copies'
import { updateSidebarDragPreviewPosition } from './worktree-sidebar-pointer-drag-dom'
import { getPointerDropStatusTarget, shouldPreferSidebarStatusDropTarget } from './status-target'
import type {
  ShouldShowWorkspaceBoardDropIndicator,
  WorktreeDropCommitContext
} from './drop-commit-context'
import {
  applyWorktreeDropPreview,
  applyWorktreeLineageDropPreview,
  clearWorktreeDropPreview,
  NO_WORKTREE_SIDEBAR_DROP_TARGET,
  updateLatestWorktreeStatusDropTarget,
  type WorktreePointerDrag,
  type WorktreeRowDragState,
  type WorktreeSidebarLineageDropTarget
} from './row-state'

const REORDER_INTENT_DELAY_MS = 160

export type WorktreePointerDragFrameArgs = {
  drag: WorktreePointerDrag
  ctx: WorktreeDropCommitContext
  workspaceBoardOpen: boolean
  onWorkspaceBoardDragPreviewStart: () => void
  shouldShowWorkspaceBoardDropIndicator: ShouldShowWorkspaceBoardDropIndicator
  setWorktreeDragState: React.Dispatch<React.SetStateAction<WorktreeRowDragState>>
  setDragOverStatus: (status: WorkspaceStatus | null) => void
  setPinDragOver: (pinDragOver: boolean) => void
}

function closedUpOffsetsFor(
  drag: WorktreePointerDrag,
  ctx: WorktreeDropCommitContext,
  liftedWorktreeIds: readonly string[]
): { offsets: ReadonlyMap<string, number>; trailingOffset: number } {
  return ctx.computeWorktreeClosedUpOffsets(liftedWorktreeIds, drag.worktreeKey, null)
}

function showStatusHoverWithoutInsertionLine(
  args: WorktreePointerDragFrameArgs,
  target: WorktreeSidebarLineageDropTarget
): void {
  const { drag, ctx } = args
  const statusDrop = target.status
    ? ctx.computeWorktreeStatusDrop({
        pointerY: drag.currentY,
        status: target.status,
        draggedKeys: drag.reorderDraggedKeys
      })
    : null
  updateLatestWorktreeStatusDropTarget(drag, target, statusDrop)
  const liftedWorktreeIds = target.isPinDrop
    ? uniqueDraggedKeys(drag.pickedCopies)
    : target.status
      ? drag.reorderDraggedKeys
      : drag.sourceGroupLiftedKeys
  const closed = closedUpOffsetsFor(drag, ctx, liftedWorktreeIds)
  if (statusDrop) {
    clearWorkspaceKanbanSidebarDropTargetVisual()
    args.setDragOverStatus(null)
    args.setPinDragOver(false)
    const mergedOffsets =
      closed.offsets.size > 0
        ? new Map([...closed.offsets, ...statusDrop.previewOffsetsByWorktreeId])
        : statusDrop.previewOffsetsByWorktreeId
    args.setWorktreeDragState((prev) =>
      applyWorktreeDropPreview(
        prev,
        {
          ...statusDrop,
          previewOffsetsByWorktreeId: mergedOffsets,
          trailingOffset: statusDrop.trailingOffset || closed.trailingOffset
        },
        {
          pointerY: drag.currentY,
          matchPointerY: true,
          liftedWorktreeIds
        }
      )
    )
    return
  }
  args.setDragOverStatus(target.status)
  args.setPinDragOver(target.isPinDrop)
  args.setWorktreeDragState((prev) =>
    clearWorktreeDropPreview(prev, {
      pointerY: drag.currentY,
      matchPointerY: true,
      liftedWorktreeIds,
      previewOffsetsByWorktreeId: closed.offsets,
      trailingOffset: closed.trailingOffset
    })
  )
}

function clearInsertionLine(
  args: WorktreePointerDragFrameArgs,
  liftedWorktreeIds: readonly string[]
): void {
  const closed = closedUpOffsetsFor(args.drag, args.ctx, liftedWorktreeIds)
  args.setDragOverStatus(null)
  args.setPinDragOver(false)
  args.setWorktreeDragState((prev) =>
    clearWorktreeDropPreview(prev, {
      pointerY: args.drag.currentY,
      matchPointerY: true,
      liftedWorktreeIds,
      previewOffsetsByWorktreeId: closed.offsets,
      trailingOffset: closed.trailingOffset
    })
  )
}

export function flushWorktreePointerDragFrame(args: WorktreePointerDragFrameArgs): void {
  const { drag, ctx } = args
  drag.frameId = null
  if (!drag.active || !drag.preview) {
    return
  }
  delete drag.preview.dataset.worktreeSidebarNesting
  updateSidebarDragPreviewPosition({
    preview: drag.preview,
    pointerX: drag.currentX,
    pointerY: drag.currentY,
    offsetX: drag.previewOffsetX,
    offsetY: drag.previewOffsetY
  })
  const outsideWindow =
    Boolean(window.api?.ownership?.dropTarget) &&
    classifyWindowDropRelease({
      clientX: drag.currentX,
      clientY: drag.currentY,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight
    }) !== 'local'
  if (outsideWindow) {
    drag.reorderIntent = null
    drag.latestStatusDropTarget = null
    clearWorkspaceKanbanSidebarDropTargetVisual()
    clearInsertionLine(args, uniqueDraggedKeys(drag.pickedCopies))
    return
  }
  if (drag.windowOnly) {
    clearInsertionLine(args, [])
    return
  }
  if (!ctx.refreshWorktreeDragSession()) {
    ctx.clearWorktreeDrag()
    return
  }
  // Expose the board drop target when dragging starts, before the pointer reaches the sidebar edge.
  if (
    !drag.workspaceBoardDragPreviewRequested &&
    !args.workspaceBoardOpen &&
    !hasWorkspaceKanbanSidebarDropBoard()
  ) {
    drag.workspaceBoardDragPreviewRequested = true
    args.onWorkspaceBoardDragPreviewStart()
  }
  const boardTarget = updateWorkspaceKanbanSidebarDropTargetVisual({
    x: drag.currentX,
    y: drag.currentY,
    shouldShowDropIndicator: (target) =>
      Boolean(
        target.status &&
        args.shouldShowWorkspaceBoardDropIndicator(
          drag.reorderDraggedIds,
          target.status,
          drag.draggedCopies
        )
      )
  })
  drag.latestBoardDropTarget = {
    target: boardTarget,
    x: drag.currentX,
    y: drag.currentY
  }
  if (boardTarget.status || boardTarget.isPinDrop) {
    drag.reorderIntent = null
    drag.latestStatusDropTarget = null
    clearInsertionLine(
      args,
      boardTarget.isPinDrop ? uniqueDraggedKeys(drag.pickedCopies) : drag.reorderDraggedKeys
    )
    return
  }

  const sidebarContainer = ctx.scrollRef.current
  const preferredStatusTarget = ctx.getEligibleLineageDropTarget(
    sidebarContainer
      ? getPointerDropStatusTarget({
          container: sidebarContainer,
          x: drag.currentX,
          y: drag.currentY
        })
      : NO_WORKTREE_SIDEBAR_DROP_TARGET,
    drag.pickedCopies
  )
  const lineageParentIdentity = preferredStatusTarget.lineageParentIdentity
  if (lineageParentIdentity) {
    drag.reorderIntent = null
    updateLatestWorktreeStatusDropTarget(drag, preferredStatusTarget, null)
    clearWorkspaceKanbanSidebarDropTargetVisual()
    drag.preview.dataset.worktreeSidebarNesting = 'true'
    updateSidebarDragPreviewPosition({
      preview: drag.preview,
      pointerX: drag.currentX,
      pointerY: drag.currentY,
      offsetX: drag.previewOffsetX,
      offsetY: drag.previewOffsetY
    })
    args.setDragOverStatus(null)
    args.setPinDragOver(false)
    const lifted = uniqueDraggedKeys(drag.pickedCopies)
    const closed = closedUpOffsetsFor(drag, ctx, lifted)
    args.setWorktreeDragState((prev) =>
      applyWorktreeLineageDropPreview(
        prev,
        lineageParentIdentity,
        drag.currentY,
        lifted,
        closed.offsets,
        closed.trailingOffset
      )
    )
    return
  }
  if (
    shouldPreferSidebarStatusDropTarget({
      sourceGroupKey: drag.sourceGroupKey,
      target: preferredStatusTarget,
      workspaceStatuses: ctx.workspaceStatuses
    })
  ) {
    drag.reorderIntent = null
    showStatusHoverWithoutInsertionLine(args, preferredStatusTarget)
    return
  }

  const drop = ctx.computeWorktreeDrop(drag.currentY)
  if (!drop) {
    drag.reorderIntent = null
    showStatusHoverWithoutInsertionLine(args, preferredStatusTarget)
    return
  }
  // Let the pointer cross a reorder gutter into the card before moving its target.
  let intent = drag.reorderIntent
  if (!intent || (intent.dropIndex !== drop.dropIndex && intent.pointerY !== drag.currentY)) {
    intent = {
      dropIndex: drop.dropIndex,
      pointerY: drag.currentY,
      startedAt: performance.now()
    }
  } else {
    // Autoscroll changes slots beneath a stationary pointer without renewing intent.
    intent.dropIndex = drop.dropIndex
    intent.pointerY = drag.currentY
  }
  drag.reorderIntent = intent
  if (performance.now() - intent.startedAt < REORDER_INTENT_DELAY_MS) {
    drag.latestStatusDropTarget = null
    args.setWorktreeDragState((prev) =>
      clearWorktreeDropPreview(prev, {
        pointerY: drag.currentY,
        preserveOffsets: true,
        liftedWorktreeIds: drag.sourceGroupLiftedKeys
      })
    )
    drag.frameId = window.requestAnimationFrame(() => flushWorktreePointerDragFrame(args))
    return
  }
  drag.latestStatusDropTarget = null
  clearWorkspaceKanbanSidebarDropTargetVisual()
  args.setDragOverStatus(null)
  args.setPinDragOver(false)
  args.setWorktreeDragState((prev) =>
    applyWorktreeDropPreview(prev, drop, {
      pointerY: drag.currentY,
      matchPointerY: true,
      liftedWorktreeIds: drag.sourceGroupLiftedKeys
    })
  )
}
