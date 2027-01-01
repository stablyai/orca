import type React from 'react'
import type { Worktree } from '#shared/worktree/types'
import {
  CARD_SELECTOR,
  getCardDropTarget,
  removeCardDropIndicator,
  resolveWorkspaceKanbanCardDropCommitTarget,
  type WorkspaceKanbanCardDropTarget
} from './workspace-kanban-card-pointer-drag-dom'
import {
  createDragPreview,
  setDragDocumentStyles,
  setDraggedCardsDragging
} from './workspace-kanban-card-drag-preview-dom'
import { shouldIgnoreWorkspaceKanbanCardPointerDown } from './workspace-kanban-card-pointer-drag-start'
import type { WorkspaceKanbanCardDrag } from './workspace-kanban-card-drag-state'
import { workspaceCopiesOfKeys } from './use-workspace-kanban-card-window-drop'
import { resolveWorkspaceKanbanPointerDragSelection } from './workspace-kanban-pointer-drag-selection'

/** The drag a press on a card may become; null when the press is not on a card of this board. */
export function beginCardDrag(
  event: React.PointerEvent<HTMLElement>,
  board: HTMLElement | null,
  selection: { ids: ReadonlySet<string>; worktrees: readonly Worktree[] }
): WorkspaceKanbanCardDrag | null {
  const target = event.target
  if (!(target instanceof Element)) {
    return null
  }
  const card = target.closest<HTMLElement>(CARD_SELECTOR)
  const worktreeIdentity = card?.dataset.workspaceBoardCardId
  const worktreeId = card?.dataset.workspaceBoardWorktreeId
  if (
    !card ||
    !worktreeIdentity ||
    !worktreeId ||
    !board?.contains(card) ||
    shouldIgnoreWorkspaceKanbanCardPointerDown(target, card)
  ) {
    return null
  }
  const { worktreeIds, worktreeIdentities, worktreeKeys } =
    resolveWorkspaceKanbanPointerDragSelection({
      sourceWorktreeId: worktreeId,
      sourceWorktreeIdentity: worktreeIdentity,
      selectedWorktreeIds: selection.ids,
      selectedWorktrees: selection.worktrees
    })
  return {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    currentX: event.clientX,
    currentY: event.clientY,
    worktreeIds,
    worktreeIdentities,
    worktreeKeys,
    copies: workspaceCopiesOfKeys(worktreeKeys),
    sourceCard: card,
    lifted: undefined,
    started: false,
    frameId: null,
    latestDropTarget: null
  }
}

export function liftDraggedCards(state: WorkspaceKanbanCardDrag, board: HTMLElement | null): void {
  setDraggedCardsDragging({
    board,
    worktreeIdentities: state.worktreeIdentities,
    enabled: true
  })
  state.lifted = createDragPreview(state)
  setDragDocumentStyles(true)
}

/** Remembers the target under the pointer: a release just past it still counts. */
export function trackCardDropTarget(
  state: WorkspaceKanbanCardDrag,
  board: HTMLElement
): WorkspaceKanbanCardDropTarget {
  const target = getCardDropTarget(board, state.currentX, state.currentY)
  state.latestDropTarget = { target, x: state.currentX, y: state.currentY }
  return target
}

export function getReleasedCardDropTarget(
  state: WorkspaceKanbanCardDrag,
  board: HTMLElement
): WorkspaceKanbanCardDropTarget {
  return resolveWorkspaceKanbanCardDropCommitTarget({
    currentTarget: getCardDropTarget(board, state.currentX, state.currentY),
    latestTrackedTarget: state.latestDropTarget,
    x: state.currentX,
    y: state.currentY
  })
}

/** Takes everything the drag drew off the page. */
export function hideCardDrag(state: WorkspaceKanbanCardDrag, board: HTMLElement | null): void {
  if (state.frameId !== null) {
    window.cancelAnimationFrame(state.frameId)
  }
  setDraggedCardsDragging({
    board,
    worktreeIdentities: state.worktreeIdentities,
    enabled: false
  })
  removeCardDropIndicator()
  state.lifted?.preview.remove()
  setDragDocumentStyles(false)
}
