import { useEffect } from 'react'
import type { WorktreeDragRuntime } from './use-runtime'
import type {
  WorktreeDropCommitContext,
  WorktreeStatusDropAtIndexArgs
} from './drop-commit-context'
import { commitWorktreePointerDrop } from './pointer-commit'
import { hasPointerBeenReleased } from './header-drag-pointer-release'
import { workspaceDropHighlightSource } from './sidebar-window-drop'
import type { WorktreePointerDrag } from './row-state'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import {
  matchesDragPointerEnd,
  matchesDragPointerMove,
  trackIndependentPenContacts
} from './drag-pointer-match'

const SIDEBAR_POINTER_DRAG_THRESHOLD_PX = 4

// Capture move/up/cancel on window because drags escape their starting row.
export function useWorktreePointerDragWindowEvents(args: {
  ctx: WorktreeDropCommitContext
  runtime: WorktreeDragRuntime
  beginWorktreePointerDrag: (drag: WorktreePointerDrag) => void
  scheduleWorktreePointerDragFrame: (drag: WorktreePointerDrag) => void
  onWorkspaceBoardDragPreviewCommit: () => void
  onDropWorktreesOnWorkspaceBoard: (dropArgs: WorktreeStatusDropAtIndexArgs) => void
}): void {
  const {
    ctx,
    beginWorktreePointerDrag,
    scheduleWorktreePointerDragFrame,
    onWorkspaceBoardDragPreviewCommit,
    onDropWorktreesOnWorkspaceBoard
  } = args
  const {
    worktreePointerDragRef,
    dropHighlight,
    clearWorktreeDrag,
    followWindowEdge,
    settleWindowDrop
  } = args.runtime

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent): void => {
      const drag = worktreePointerDragRef.current
      if (!drag || !matchesDragPointerMove(drag, event)) {
        return
      }
      if (hasPointerBeenReleased(event)) {
        clearWorktreeDrag()
        return
      }
      drag.currentX = event.clientX
      drag.currentY = event.clientY
      drag.heldTarget = null
      if (!drag.active) {
        const distance = Math.hypot(drag.currentX - drag.startX, drag.currentY - drag.startY)
        if (distance < SIDEBAR_POINTER_DRAG_THRESHOLD_PX) {
          return
        }
        settleWindowDrop()
        beginWorktreePointerDrag(drag)
      }
      followWindowEdge(drag)
      event.preventDefault()
      event.stopPropagation()
      dropHighlight.update(event, workspaceDropHighlightSource(drag.pickedCopies), drag.lifted)
      scheduleWorktreePointerDragFrame(drag)
    }

    const handlePointerUp = (event: PointerEvent): void => {
      const drag = worktreePointerDragRef.current
      if (!drag || !matchesDragPointerEnd(drag, event)) {
        return
      }
      if (drag.currentX !== event.clientX || drag.currentY !== event.clientY) {
        drag.heldTarget = null
      }
      drag.currentX = event.clientX
      drag.currentY = event.clientY
      if (!drag.active) {
        worktreePointerDragRef.current = null
        return
      }
      event.preventDefault()
      event.stopPropagation()
      followWindowEdge(drag)
      commitWorktreePointerDrop({
        event,
        drag,
        ctx,
        onWorkspaceBoardDragPreviewCommit,
        onDropWorktreesOnWorkspaceBoard
      })
    }

    const handlePointerCancel = (event: PointerEvent): void => {
      const drag = worktreePointerDragRef.current
      if (!drag || !matchesDragPointerEnd(drag, event)) {
        return
      }
      clearWorktreeDrag()
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !worktreePointerDragRef.current) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      clearWorktreeDrag()
    }

    const handleBlur = (): void => {
      if (worktreePointerDragRef.current) {
        clearWorktreeDrag()
      } else {
        dropHighlight.clear()
      }
    }

    addAppKeyListener('keydown', handleKeyDown)
    const stopTrackingPenContacts = trackIndependentPenContacts(
      () => worktreePointerDragRef.current
    )
    window.addEventListener('pointermove', handlePointerMove, { capture: true })
    window.addEventListener('pointerup', handlePointerUp, { capture: true })
    window.addEventListener('pointercancel', handlePointerCancel, { capture: true })
    window.addEventListener('blur', handleBlur)
    return () => {
      removeAppKeyListener('keydown', handleKeyDown)
      stopTrackingPenContacts()
      window.removeEventListener('pointermove', handlePointerMove, { capture: true })
      window.removeEventListener('pointerup', handlePointerUp, { capture: true })
      window.removeEventListener('pointercancel', handlePointerCancel, { capture: true })
      window.removeEventListener('blur', handleBlur)
    }
  }, [
    beginWorktreePointerDrag,
    clearWorktreeDrag,
    ctx,
    dropHighlight,
    followWindowEdge,
    onDropWorktreesOnWorkspaceBoard,
    onWorkspaceBoardDragPreviewCommit,
    scheduleWorktreePointerDragFrame,
    settleWindowDrop,
    worktreePointerDragRef
  ])
}
