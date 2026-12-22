import type { WindowDrop } from '@/lib/workspace/ownership/window-drop-answer'
import { useCallback, useMemo, useRef, useState } from 'react'
import type React from 'react'
import { flushSync } from 'react-dom'
import type { WorkspaceStatus } from '../../../../../../shared/worktree/types'
import {
  isOutsideDropWindow,
  useWindowDropHighlightTracker
} from '@/lib/workspace/ownership/window-drop'
import { clearWorkspaceKanbanSidebarDropTargetVisual } from '../../workspace-board/drag/workspace-kanban-sidebar-drop'
import { setSidebarPointerDragDocumentStyles } from './worktree-sidebar-pointer-drag-dom'
import type {
  WorktreeSidebarDragPoint,
  WorktreeSidebarDragSession
} from './worktree-sidebar-drag-autoscroll'
import type { WorktreeSidebarDropAnchor } from './worktree-sidebar-drag-geometry'
import type { WorktreeLift } from './lifted-workspace-rows'
import { isMultiCardDrag } from './status-target'
import {
  WORKTREE_ROW_DRAG_INITIAL_STATE,
  type WorktreePointerDrag,
  type WorktreeRowDragState
} from './row-state'

export type WorktreeDragRuntime = ReturnType<typeof useWorktreeDragRuntime>

export function useWorktreeDragRuntime(args: {
  worktreeDragSessionRef: React.MutableRefObject<WorktreeSidebarDragSession | null>
  statusDropAnchorsRef: React.MutableRefObject<Map<string, WorktreeSidebarDropAnchor>>
  onWorkspaceBoardDragPreviewCancel: () => void
  setWorktreeLift: React.Dispatch<React.SetStateAction<WorktreeLift | null>>
}) {
  const {
    worktreeDragSessionRef,
    statusDropAnchorsRef,
    onWorkspaceBoardDragPreviewCancel,
    setWorktreeLift
  } = args
  const [dragOverStatus, setDragOverStatus] = useState<WorkspaceStatus | null>(null)
  const [pinDragOver, setPinDragOver] = useState(false)
  const [nativeLineageDropTargetIdentity, setNativeLineageDropTargetIdentity] = useState<
    string | null
  >(null)
  const [worktreeDragState, setWorktreeDragState] = useState<WorktreeRowDragState>(
    WORKTREE_ROW_DRAG_INITIAL_STATE
  )
  const worktreePointerDragRef = useRef<WorktreePointerDrag | null>(null)
  const dropHighlight = useWindowDropHighlightTracker()
  const pointerAutoscrollFrameIdRef = useRef<number | null>(null)
  const pointerAutoscrollLastFrameTimeRef = useRef<number | null>(null)
  const nativeAutoscrollFrameIdRef = useRef<number | null>(null)
  const nativeAutoscrollLastFrameTimeRef = useRef<number | null>(null)
  const nativeLatestPointRef = useRef<WorktreeSidebarDragPoint | null>(null)
  const suppressWorktreeClickUntilRef = useRef(0)
  const windowDropRef = useRef<WindowDrop | null>(null)

  const cancelWorktreePointerAutoscroll = useCallback(() => {
    if (pointerAutoscrollFrameIdRef.current !== null) {
      window.cancelAnimationFrame(pointerAutoscrollFrameIdRef.current)
      pointerAutoscrollFrameIdRef.current = null
    }
    pointerAutoscrollLastFrameTimeRef.current = null
  }, [])

  const cancelWorktreeNativeAutoscroll = useCallback(() => {
    if (nativeAutoscrollFrameIdRef.current !== null) {
      window.cancelAnimationFrame(nativeAutoscrollFrameIdRef.current)
      nativeAutoscrollFrameIdRef.current = null
    }
    nativeAutoscrollLastFrameTimeRef.current = null
    nativeLatestPointRef.current = null
  }, [])

  const cleanupWorktreePointerDrag = useCallback(
    (windowDrop?: WindowDrop) => {
      const drag = worktreePointerDragRef.current
      dropHighlight.clear(windowDrop)
      cancelWorktreePointerAutoscroll()
      setNativeLineageDropTargetIdentity(null)
      if (!drag) {
        return
      }
      if (drag.frameId !== null) {
        window.cancelAnimationFrame(drag.frameId)
      }
      drag.preview?.remove()
      worktreePointerDragRef.current = null
      setSidebarPointerDragDocumentStyles(false)
      setDragOverStatus(null)
      setPinDragOver(false)
      clearWorkspaceKanbanSidebarDropTargetVisual()
      onWorkspaceBoardDragPreviewCancel()
    },
    [cancelWorktreePointerAutoscroll, dropHighlight, onWorkspaceBoardDragPreviewCancel]
  )

  const settleCards = useCallback(() => {
    windowDropRef.current = null
    setWorktreeDragState(WORKTREE_ROW_DRAG_INITIAL_STATE)
    setWorktreeLift(null)
  }, [setWorktreeLift])

  /** A new drag needs the list as it is, so an earlier drop still being answered lets go of it. */
  const settleWindowDrop = useCallback(() => {
    if (windowDropRef.current) {
      settleCards()
    }
  }, [settleCards])

  const clearWorktreeDrag = useCallback(
    (windowDrop?: WindowDrop) => {
      cleanupWorktreePointerDrag(windowDrop)
      cancelWorktreeNativeAutoscroll()
      worktreeDragSessionRef.current = null
      statusDropAnchorsRef.current.clear()
      if (!windowDrop) {
        settleCards()
        return
      }
      windowDropRef.current = windowDrop
      void windowDrop.settled.then(() => {
        if (windowDropRef.current === windowDrop) {
          settleCards()
        }
      })
    },
    [
      cancelWorktreeNativeAutoscroll,
      cleanupWorktreePointerDrag,
      settleCards,
      statusDropAnchorsRef,
      worktreeDragSessionRef
    ]
  )

  // Keep handler-bundle identity stable for memoized cards until meaningful inputs change.
  /** Several cards leave, or are back in the list, before anything is measured against them. */
  const followWindowEdge = useCallback(
    (drag: WorktreePointerDrag): void => {
      if (!isMultiCardDrag(drag)) {
        return
      }
      const outside = isOutsideDropWindow(drag.currentX, drag.currentY)
      if (outside === drag.outside) {
        return
      }
      drag.outside = outside
      drag.heldTarget = null
      statusDropAnchorsRef.current.clear()
      if (worktreeDragSessionRef.current) {
        worktreeDragSessionRef.current.anchor = null
      }
      const inside = drag.windowOnly
        ? null
        : { identities: drag.reorderUnitDraggedKeys, slot: drag.worktreeKey }
      flushSync(() =>
        setWorktreeLift(outside ? { identities: drag.reorderDraggedKeys, slot: null } : inside)
      )
    },
    [setWorktreeLift, statusDropAnchorsRef, worktreeDragSessionRef]
  )

  return useMemo(
    () => ({
      dragOverStatus,
      setDragOverStatus,
      pinDragOver,
      setPinDragOver,
      nativeLineageDropTargetIdentity,
      setNativeLineageDropTargetIdentity,
      worktreeDragState,
      setWorktreeDragState,
      setWorktreeLift,
      worktreePointerDragRef,
      dropHighlight,
      pointerAutoscrollFrameIdRef,
      pointerAutoscrollLastFrameTimeRef,
      nativeAutoscrollFrameIdRef,
      nativeAutoscrollLastFrameTimeRef,
      nativeLatestPointRef,
      suppressWorktreeClickUntilRef,
      cancelWorktreePointerAutoscroll,
      cancelWorktreeNativeAutoscroll,
      clearWorktreeDrag,
      settleWindowDrop,
      followWindowEdge
    }),
    [
      cancelWorktreeNativeAutoscroll,
      cancelWorktreePointerAutoscroll,
      clearWorktreeDrag,
      dropHighlight,
      dragOverStatus,
      followWindowEdge,
      nativeLineageDropTargetIdentity,
      pinDragOver,
      setWorktreeLift,
      settleWindowDrop,
      worktreeDragState
    ]
  )
}
