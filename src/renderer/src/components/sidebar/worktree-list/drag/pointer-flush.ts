import type React from 'react'
import type { WorkspaceStatus } from '#shared/worktree/types'
import {
  clearWorkspaceKanbanSidebarDropTargetVisual,
  hasWorkspaceKanbanSidebarDropBoard,
  updateWorkspaceKanbanSidebarDropTargetVisual
} from '../../workspace-board/drag/workspace-kanban-sidebar-drop'
import { updateSidebarDragPreviewPosition } from '@/lib/dom/worktree-sidebar-pointer-drag-dom'
import {
  getPointerDragTarget,
  isMultiCardDrag,
  shouldPreferSidebarStatusDropTarget
} from './status-target'
import { isBackAtDragStart } from './worktree-sidebar-drag-autoscroll'
import { getPointerDropTagSection } from './tag-target'
import type {
  ShouldShowWorkspaceBoardDropIndicator,
  WorktreeDropCommitContext
} from './drop-commit-context'
import type { WorktreeLift } from './lifted-workspace-rows'
import {
  applyWorktreeDropPreview,
  applyWorktreeLineageDropPreview,
  clearWorktreeDropPreview,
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
  setWorktreeLift: React.Dispatch<React.SetStateAction<WorktreeLift | null>>
  setDragOverStatus: (status: WorkspaceStatus | null) => void
  setPinDragOver: (pinDragOver: boolean) => void
  setDragOverTagSection: (sectionKey: string | null) => void
  onPlaced?: () => void
}

/** Take the cards this target moves out of the list. A single card only ever leaves its slot empty. */
function liftMovingCards(
  { drag, setWorktreeLift }: WorktreePointerDragFrameArgs,
  moving: 'group' | 'all' | 'all-and-slot'
): void {
  if (!isMultiCardDrag(drag)) {
    return
  }
  const identities = moving === 'group' ? drag.reorderUnitDraggedKeys : drag.reorderDraggedKeys
  const slot = moving === 'all-and-slot' ? null : drag.worktreeKey
  setWorktreeLift((shown) =>
    shown?.identities === identities && shown.slot === slot ? shown : { identities, slot }
  )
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
  liftMovingCards(args, target.isPinDrop ? 'all-and-slot' : target.status ? 'all' : 'group')
  if (statusDrop) {
    clearWorkspaceKanbanSidebarDropTargetVisual()
    args.setDragOverStatus(null)
    args.setPinDragOver(false)
    args.setWorktreeDragState((prev) =>
      applyWorktreeDropPreview(prev, statusDrop, {
        pointerY: drag.currentY,
        matchPointerY: true
      })
    )
    return
  }
  args.setDragOverStatus(target.status)
  args.setPinDragOver(target.isPinDrop)
  args.setWorktreeDragState((prev) =>
    clearWorktreeDropPreview(prev, { pointerY: drag.currentY, matchPointerY: true })
  )
}

function clearInsertionLine(args: WorktreePointerDragFrameArgs): void {
  args.setDragOverTagSection(null)
  args.setDragOverStatus(null)
  args.setPinDragOver(false)
  args.setWorktreeDragState((prev) =>
    clearWorktreeDropPreview(prev, { pointerY: args.drag.currentY, matchPointerY: true })
  )
}

/** A card that changed group mid-drag has no slot to go back to, but can still leave this window. */
function loseListPlace(args: WorktreePointerDragFrameArgs): void {
  const { drag, ctx } = args
  const listed = ctx
    .getWorktreeDragGroups()
    .some(({ worktreeIds }) => worktreeIds.includes(drag.worktreeKey))
  if (!listed || !window.api?.ownership?.dropTarget) {
    ctx.clearWorktreeDrag()
    return
  }
  drag.windowOnly = true
  clearWorkspaceKanbanSidebarDropTargetVisual()
  clearInsertionLine(args)
}

export function flushWorktreePointerDragFrame(args: WorktreePointerDragFrameArgs): void {
  placeWorktreePointerDrag(args)
  args.onPlaced?.()
}

function placeWorktreePointerDrag(args: WorktreePointerDragFrameArgs): void {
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
  if (drag.outside) {
    drag.reorderIntent = null
    drag.latestStatusDropTarget = null
    drag.latestBoardDropTarget = null
    clearWorkspaceKanbanSidebarDropTargetVisual()
    clearInsertionLine(args)
    return
  }
  if (drag.windowOnly) {
    return
  }
  if (!ctx.refreshWorktreeDragSession()) {
    loseListPlace(args)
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
    clearInsertionLine(args)
    liftMovingCards(args, 'all')
    return
  }

  if (isBackAtDragStart(drag.start, drag.currentY, ctx.scrollRef.current)) {
    drag.reorderIntent = null
    drag.latestStatusDropTarget = null
    clearInsertionLine(args)
    args.setWorktreeLift(null)
    args.setDragOverTagSection(null)
    return
  }

  const sidebarContainer = ctx.scrollRef.current
  const tagSection = sidebarContainer
    ? getPointerDropTagSection({ container: sidebarContainer, x: drag.currentX, y: drag.currentY })
    : null
  // Why mirror the commit rule: highlight only where a release would add the tag.
  if (tagSection && tagSection !== drag.sourceGroupKey) {
    drag.reorderIntent = null
    drag.latestStatusDropTarget = null
    clearInsertionLine(args)
    args.setWorktreeLift(null)
    args.setDragOverTagSection(tagSection)
    return
  }
  args.setDragOverTagSection(null)
  const preferredStatusTarget = getPointerDragTarget(drag, ctx, drag.currentX, drag.currentY)
  const lineageParentIdentity = preferredStatusTarget.lineageParentIdentity
  if (lineageParentIdentity) {
    drag.reorderIntent = null
    liftMovingCards(args, 'all')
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
    args.setWorktreeDragState((prev) =>
      applyWorktreeLineageDropPreview(prev, lineageParentIdentity, drag.currentY)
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
        preserveOffsets: true
      })
    )
    drag.frameId = window.requestAnimationFrame(() => flushWorktreePointerDragFrame(args))
    return
  }
  drag.latestStatusDropTarget = null
  liftMovingCards(args, 'group')
  clearWorkspaceKanbanSidebarDropTargetVisual()
  args.setDragOverStatus(null)
  args.setPinDragOver(false)
  args.setWorktreeDragState((prev) =>
    applyWorktreeDropPreview(prev, drop, { pointerY: drag.currentY, matchPointerY: true })
  )
}
