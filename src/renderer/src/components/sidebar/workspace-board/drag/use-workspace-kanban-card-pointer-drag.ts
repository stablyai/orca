import { endWindowDrag } from '@/lib/workspace/ownership/window-drag-log'
import { useCallback, useEffect, useRef } from 'react'
import type React from 'react'
import type { WindowDrop } from '@/lib/workspace/ownership/window-drop-answer'
import { dropWorkspacesOutsideWindow } from '../../worktree-list/drag/sidebar-window-drop'
import {
  CARD_SELECTOR,
  getCardDropTarget,
  removeCardDropIndicator,
  resolveWorkspaceKanbanCardDropCommitTarget,
  updateCardDropIndicator
} from './workspace-kanban-card-pointer-drag-dom'
import {
  createDragPreview,
  setDragDocumentStyles,
  setDraggedCardsDragging,
  updateDragPreviewPosition
} from './workspace-kanban-card-drag-preview-dom'
import {
  shouldIgnoreWorkspaceKanbanCardPointerDown,
  shouldStartWorkspaceKanbanCardPointerDrag
} from './workspace-kanban-card-pointer-drag-start'
import type { WorkspaceKanbanCardDrag } from './workspace-kanban-card-drag-state'
import {
  useWorkspaceKanbanCardWindowDrop,
  workspaceCopiesOfKeys
} from './use-workspace-kanban-card-window-drop'
import {
  resolveWorkspaceKanbanPointerDragSelection,
  type UseWorkspaceKanbanCardPointerDragParams
} from './workspace-kanban-pointer-drag-selection'

const POINTER_DRAG_THRESHOLD = 5

export function useWorkspaceKanbanCardPointerDrag({
  open,
  boardRef,
  selectedWorktreeIds,
  selectedWorktrees,
  onDropWorktreesInStatus,
  onShouldShowDropIndicator,
  onPinWorktrees,
  onDragTargetChange,
  onPinDragTargetChange
}: UseWorkspaceKanbanCardPointerDragParams): {
  isPointerDragActiveRef: React.MutableRefObject<boolean>
  onCardPointerDownCapture: (event: React.PointerEvent<HTMLElement>) => void
} {
  const dragRef = useRef<WorkspaceKanbanCardDrag | null>(null)
  const isPointerDragActiveRef = useRef(false)
  const windowDrop = useWorkspaceKanbanCardWindowDrop()
  const suppressClickUntilRef = useRef(0)
  const selectedWorktreeIdsRef = useRef(selectedWorktreeIds)
  const selectedWorktreesRef = useRef(selectedWorktrees)
  const dropWorktreesInStatusRef = useRef(onDropWorktreesInStatus)
  const shouldShowDropIndicatorRef = useRef(onShouldShowDropIndicator)
  const pinWorktreesRef = useRef(onPinWorktrees)
  const dragTargetChangeRef = useRef(onDragTargetChange)
  const pinDragTargetChangeRef = useRef(onPinDragTargetChange)

  // Stable document handlers must read current selection and drop callbacks during drags.
  selectedWorktreeIdsRef.current = selectedWorktreeIds
  selectedWorktreesRef.current = selectedWorktrees
  dropWorktreesInStatusRef.current = onDropWorktreesInStatus
  shouldShowDropIndicatorRef.current = onShouldShowDropIndicator
  pinWorktreesRef.current = onPinWorktrees
  dragTargetChangeRef.current = onDragTargetChange
  pinDragTargetChangeRef.current = onPinDragTargetChange

  const clearDragTarget = useCallback(() => {
    dragTargetChangeRef.current(null)
    pinDragTargetChangeRef.current(false)
  }, [])

  const stopPointerDrag = useCallback(
    (commit: boolean, leaving?: WindowDrop) => {
      const state = dragRef.current
      if (!state) {
        return
      }
      windowDrop.clear(leaving)
      const commitTarget =
        commit && state.started && boardRef.current
          ? resolveWorkspaceKanbanCardDropCommitTarget({
              currentTarget: getCardDropTarget(boardRef.current, state.currentX, state.currentY),
              latestTrackedTarget: state.latestDropTarget,
              x: state.currentX,
              y: state.currentY
            })
          : null
      dragRef.current = null
      if (state.frameId !== null) {
        window.cancelAnimationFrame(state.frameId)
      }
      setDraggedCardsDragging({
        board: boardRef.current,
        worktreeIdentities: state.worktreeIdentities,
        enabled: false
      })
      removeCardDropIndicator()
      state.lifted?.preview.remove()
      setDragDocumentStyles(false)
      clearDragTarget()

      if (!state.started) {
        return
      }

      isPointerDragActiveRef.current = false
      suppressClickUntilRef.current = performance.now() + 250
      if (!commit || !commitTarget) {
        return
      }

      if (commitTarget.isPinDrop) {
        pinWorktreesRef.current(state.worktreeKeys)
      } else if (commitTarget.status) {
        dropWorktreesInStatusRef.current({
          worktreeKeys: state.worktreeKeys,
          status: commitTarget.status,
          dropIndex: commitTarget.dropIndex
        })
      }
    },
    [boardRef, clearDragTarget, windowDrop]
  )

  const startPointerDrag = useCallback(
    (state: WorkspaceKanbanCardDrag) => {
      state.started = true
      isPointerDragActiveRef.current = true
      setDraggedCardsDragging({
        board: boardRef.current,
        worktreeIdentities: state.worktreeIdentities,
        enabled: true
      })
      state.lifted = createDragPreview(state)
      setDragDocumentStyles(true)
    },
    [boardRef]
  )

  const updatePointerDragTarget = useCallback(
    (state: WorkspaceKanbanCardDrag) => {
      const board = boardRef.current
      if (!board) {
        clearDragTarget()
        removeCardDropIndicator()
        return
      }
      const dropTarget = getCardDropTarget(board, state.currentX, state.currentY)
      state.latestDropTarget = {
        target: dropTarget,
        x: state.currentX,
        y: state.currentY
      }
      pinDragTargetChangeRef.current(dropTarget.isPinDrop)
      dragTargetChangeRef.current(dropTarget.status)
      if (
        dropTarget.status &&
        shouldShowDropIndicatorRef.current(state.worktreeKeys, dropTarget.status)
      ) {
        updateCardDropIndicator(board, dropTarget)
      } else {
        removeCardDropIndicator()
      }
    },
    [boardRef, clearDragTarget]
  )

  const flushPointerDragFrame = useCallback(() => {
    const state = dragRef.current
    if (!state) {
      return
    }
    state.frameId = null
    if (!state.started) {
      return
    }
    updateDragPreviewPosition(state)
    updatePointerDragTarget(state)
  }, [updatePointerDragTarget])

  const schedulePointerDragFrame = useCallback(
    (state: WorkspaceKanbanCardDrag) => {
      if (state.frameId !== null) {
        return
      }
      state.frameId = window.requestAnimationFrame(flushPointerDragFrame)
    },
    [flushPointerDragFrame]
  )

  useEffect(() => {
    if (!open) {
      stopPointerDrag(false)
      return
    }

    const handlePointerMove = (event: PointerEvent): void => {
      const state = dragRef.current
      if (!state || event.pointerId !== state.pointerId) {
        return
      }
      state.currentX = event.clientX
      state.currentY = event.clientY
      const distance = Math.hypot(event.clientX - state.startX, event.clientY - state.startY)
      if (!state.started && distance >= POINTER_DRAG_THRESHOLD) {
        startPointerDrag(state)
      }
      if (!state.started) {
        return
      }
      event.preventDefault()
      windowDrop.follow(event, state.copies, state.lifted)
      schedulePointerDragFrame(state)
    }

    const handlePointerUp = (event: PointerEvent): void => {
      const state = dragRef.current
      if (!state || event.pointerId !== state.pointerId) {
        return
      }
      state.currentX = event.clientX
      state.currentY = event.clientY
      if (state.started) {
        event.preventDefault()
      }
      const leaving =
        (state.started && dropWorkspacesOutsideWindow(event, state.copies)) || undefined
      stopPointerDrag(!leaving, leaving)
    }

    const handlePointerCancel = (event: PointerEvent): void => {
      if (event.pointerId === dragRef.current?.pointerId) {
        endWindowDrag('pointercancel')
        stopPointerDrag(false)
      }
    }

    const handleClick = (event: MouseEvent): void => {
      if (performance.now() > suppressClickUntilRef.current) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
    }

    const handleBlur = (): void => {
      endWindowDrag('blur')
      stopPointerDrag(false)
    }

    document.addEventListener('pointermove', handlePointerMove, true)
    document.addEventListener('pointerup', handlePointerUp, true)
    document.addEventListener('pointercancel', handlePointerCancel, true)
    document.addEventListener('click', handleClick, true)
    window.addEventListener('blur', handleBlur)
    return () => {
      document.removeEventListener('pointermove', handlePointerMove, true)
      document.removeEventListener('pointerup', handlePointerUp, true)
      document.removeEventListener('pointercancel', handlePointerCancel, true)
      document.removeEventListener('click', handleClick, true)
      window.removeEventListener('blur', handleBlur)
      stopPointerDrag(false)
    }
  }, [open, schedulePointerDragFrame, startPointerDrag, stopPointerDrag, windowDrop])

  const onCardPointerDownCapture = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (!open || !shouldStartWorkspaceKanbanCardPointerDrag(event.nativeEvent)) {
        return
      }
      const target = event.target
      if (!(target instanceof Element)) {
        return
      }
      const card = target.closest<HTMLElement>(CARD_SELECTOR)
      const worktreeIdentity = card?.dataset.workspaceBoardCardId
      const worktreeId = card?.dataset.workspaceBoardWorktreeId
      const board = boardRef.current
      if (
        !card ||
        !worktreeIdentity ||
        !worktreeId ||
        !board?.contains(card) ||
        shouldIgnoreWorkspaceKanbanCardPointerDown(target, card)
      ) {
        return
      }

      const selectedWorktrees = selectedWorktreesRef.current
      const { worktreeIds, worktreeIdentities, worktreeKeys } =
        resolveWorkspaceKanbanPointerDragSelection({
          sourceWorktreeId: worktreeId,
          sourceWorktreeIdentity: worktreeIdentity,
          selectedWorktreeIds: selectedWorktreeIdsRef.current,
          selectedWorktrees
        })
      dragRef.current = {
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
    },
    [boardRef, open]
  )

  return { isPointerDragActiveRef, onCardPointerDownCapture }
}
