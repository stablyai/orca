import type { DraggedWorktreeCopies } from './dragged-worktree-copies'
import type { DragPointerSession } from './drag-pointer-match'
import type { WorkspaceKanbanCardTrackedDropTarget } from '../../workspace-board/drag/workspace-kanban-card-pointer-drag-dom'
import type { WorktreeSidebarDragRect } from './worktree-sidebar-drag-autoscroll'
import type {
  WorktreeSidebarDropPreview,
  WorktreeSidebarStatusDropTarget,
  WorktreeSidebarTrackedStatusDropTarget
} from './worktree-sidebar-drop-preview'

export type WorktreeRowDragState = {
  /** Host identity of the dragged card; preview offsets are keyed the same way. */
  draggingWorktreeId: string | null
  /** Host identities of all rows currently lifted out of the sidebar (matches what moves on drop). */
  liftedWorktreeIds: readonly string[]
  sourceGroupKey: string | null
  dropIndex: number | null
  dropIndicatorY: number | null
  previewOffsetsByWorktreeId: ReadonlyMap<string, number>
  /** Vertical shift applied to sections below sourceGroupKey when multi-lift shrinks the group. */
  trailingOffset: number
  pointerY: number | null
  lineageDropTargetIdentity: string | null
}

export const EMPTY_WORKTREE_DRAG_PREVIEW_OFFSETS: ReadonlyMap<string, number> = new Map()
export const EMPTY_LIFTED_WORKTREE_IDS: readonly string[] = []

export const WORKTREE_ROW_DRAG_INITIAL_STATE: WorktreeRowDragState = {
  draggingWorktreeId: null,
  liftedWorktreeIds: EMPTY_LIFTED_WORKTREE_IDS,
  sourceGroupKey: null,
  dropIndex: null,
  dropIndicatorY: null,
  previewOffsetsByWorktreeId: EMPTY_WORKTREE_DRAG_PREVIEW_OFFSETS,
  trailingOffset: 0,
  pointerY: null,
  lineageDropTargetIdentity: null
}

export type WorktreePointerDrag = DragPointerSession & {
  windowOnly?: boolean
  sourceRow: HTMLElement
  startX: number
  startY: number
  currentX: number
  currentY: number
  worktreeId: string
  /** Host identity of the pressed card. */
  worktreeKey: string
  draggedIds: readonly string[]
  /** The cards picked up, before visible descendants join; a lineage drop nests only these. */
  pickedCopies: DraggedWorktreeCopies
  draggedCopies: DraggedWorktreeCopies
  reorderDraggedIds: readonly string[]
  reorderDraggedKeys: readonly string[]
  reorderUnitDraggedKeys: readonly string[]
  /** Subset of dragged keys belonging to sourceGroupKey (the rows that move on a local reorder). */
  sourceGroupLiftedKeys: readonly string[]
  sourceGroupKey: string
  rects: readonly WorktreeSidebarDragRect[]
  active: boolean
  preview: HTMLElement | null
  previewOffsetX: number
  previewOffsetY: number
  workspaceBoardDragPreviewRequested: boolean
  frameId: number | null
  reorderIntent: { dropIndex: number; pointerY: number; startedAt: number } | null
  latestBoardDropTarget: WorkspaceKanbanCardTrackedDropTarget | null
  latestStatusDropTarget: WorktreeSidebarTrackedStatusDropTarget | null
}

export type WorktreeSidebarLineageDropTarget = WorktreeSidebarStatusDropTarget & {
  lineageParentIdentity: string | null
}

export const NO_WORKTREE_SIDEBAR_DROP_TARGET: WorktreeSidebarLineageDropTarget = {
  status: null,
  isPinDrop: false,
  lineageParentIdentity: null
}

export function areWorktreeDragPreviewOffsetsEqual(
  a: ReadonlyMap<string, number>,
  b: ReadonlyMap<string, number>
): boolean {
  if (a === b) {
    return true
  }
  if (a.size !== b.size) {
    return false
  }
  for (const [key, value] of a) {
    if (b.get(key) !== value) {
      return false
    }
  }
  return true
}

export function areWorktreeStringListsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) {
    return true
  }
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}

export function updateLatestWorktreeStatusDropTarget(
  drag: WorktreePointerDrag,
  target: WorktreeSidebarLineageDropTarget,
  preview: WorktreeSidebarDropPreview | null
): void {
  drag.latestStatusDropTarget =
    target.status || target.isPinDrop || target.lineageParentIdentity
      ? {
          target,
          preview,
          x: drag.currentX,
          y: drag.currentY
        }
      : null
}

// Pointer updates repaint on Y-only movement; native drag preserves the previous state identity.
export function clearWorktreeDropPreview(
  previous: WorktreeRowDragState,
  args: {
    pointerY: number | null
    matchPointerY?: boolean
    preserveOffsets?: boolean
    previewOffsetsByWorktreeId?: ReadonlyMap<string, number>
    trailingOffset?: number
    liftedWorktreeIds?: readonly string[]
  }
): WorktreeRowDragState {
  const nextOffsets = args.preserveOffsets
    ? previous.previewOffsetsByWorktreeId
    : (args.previewOffsetsByWorktreeId ?? EMPTY_WORKTREE_DRAG_PREVIEW_OFFSETS)
  const nextTrailing = args.preserveOffsets ? previous.trailingOffset : (args.trailingOffset ?? 0)
  const nextLifted = args.liftedWorktreeIds ?? previous.liftedWorktreeIds
  const unchanged =
    previous.lineageDropTargetIdentity === null &&
    previous.dropIndex === null &&
    previous.dropIndicatorY === null &&
    previous.trailingOffset === nextTrailing &&
    areWorktreeDragPreviewOffsetsEqual(previous.previewOffsetsByWorktreeId, nextOffsets) &&
    areWorktreeStringListsEqual(previous.liftedWorktreeIds, nextLifted) &&
    (args.matchPointerY !== true || previous.pointerY === args.pointerY)
  return unchanged
    ? previous
    : {
        ...previous,
        liftedWorktreeIds: nextLifted,
        lineageDropTargetIdentity: null,
        dropIndex: null,
        dropIndicatorY: null,
        previewOffsetsByWorktreeId: nextOffsets,
        trailingOffset: nextTrailing,
        pointerY: args.pointerY
      }
}

export function applyWorktreeDropPreview(
  previous: WorktreeRowDragState,
  drop: WorktreeSidebarDropPreview,
  args: {
    pointerY: number
    matchPointerY?: boolean
    liftedWorktreeIds?: readonly string[]
  }
): WorktreeRowDragState {
  const nextLifted = args.liftedWorktreeIds ?? previous.liftedWorktreeIds
  const nextTrailing = drop.trailingOffset ?? 0
  const unchanged =
    previous.lineageDropTargetIdentity === null &&
    previous.dropIndex === drop.dropIndex &&
    previous.dropIndicatorY === drop.dropIndicatorY &&
    previous.trailingOffset === nextTrailing &&
    (args.matchPointerY !== true || previous.pointerY === args.pointerY) &&
    areWorktreeStringListsEqual(previous.liftedWorktreeIds, nextLifted) &&
    areWorktreeDragPreviewOffsetsEqual(
      previous.previewOffsetsByWorktreeId,
      drop.previewOffsetsByWorktreeId
    )
  return unchanged
    ? previous
    : {
        ...previous,
        ...drop,
        trailingOffset: nextTrailing,
        liftedWorktreeIds: nextLifted,
        lineageDropTargetIdentity: null,
        pointerY: args.pointerY
      }
}

export function applyWorktreeLineageDropPreview(
  previous: WorktreeRowDragState,
  lineageDropTargetIdentity: string,
  pointerY: number,
  liftedWorktreeIds?: readonly string[],
  previewOffsetsByWorktreeId?: ReadonlyMap<string, number>,
  trailingOffset?: number
): WorktreeRowDragState {
  const nextLifted = liftedWorktreeIds ?? previous.liftedWorktreeIds
  const nextOffsets = previewOffsetsByWorktreeId ?? previous.previewOffsetsByWorktreeId
  const nextTrailing = trailingOffset ?? previous.trailingOffset
  if (
    previous.lineageDropTargetIdentity === lineageDropTargetIdentity &&
    previous.dropIndex === null &&
    previous.dropIndicatorY === null &&
    previous.pointerY === pointerY &&
    previous.trailingOffset === nextTrailing &&
    areWorktreeStringListsEqual(previous.liftedWorktreeIds, nextLifted) &&
    areWorktreeDragPreviewOffsetsEqual(previous.previewOffsetsByWorktreeId, nextOffsets)
  ) {
    return previous
  }
  // Keep the target under the pointer when switching from a reorder gap to nesting.
  return {
    ...previous,
    liftedWorktreeIds: nextLifted,
    lineageDropTargetIdentity,
    dropIndex: null,
    dropIndicatorY: null,
    previewOffsetsByWorktreeId: nextOffsets,
    trailingOffset: nextTrailing,
    pointerY
  }
}
