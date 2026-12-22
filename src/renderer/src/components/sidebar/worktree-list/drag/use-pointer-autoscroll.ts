import {
  requestVirtualizedScrollAnchorRecord,
  supersedeVirtualizedScrollAnchorRestore
} from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import { useCallback } from 'react'
import type React from 'react'
import { getWorktreeSidebarDragAutoscroll } from './worktree-sidebar-drag-autoscroll'
import { keepListRect } from './worktree-sidebar-pointer-drag-dom'
import type { WorktreeDragRuntime } from './use-runtime'
import type { WorktreeDragSession } from './use-session'
import type { WorktreePointerDrag } from './row-state'

// Refresh drag geometry on each autoscrolled frame so the insertion line tracks the correct row.
export function useWorktreePointerDragAutoscroll(args: {
  session: WorktreeDragSession
  runtime: WorktreeDragRuntime
  scrollRef: React.RefObject<HTMLDivElement | null>
  markScrollMovement: () => void
  scheduleWorktreePointerDragFrame: (drag: WorktreePointerDrag) => void
}): () => void {
  const { session, runtime, scrollRef, markScrollMovement, scheduleWorktreePointerDragFrame } = args
  const {
    worktreePointerDragRef,
    pointerAutoscrollFrameIdRef,
    pointerAutoscrollLastFrameTimeRef,
    cancelWorktreePointerAutoscroll,
    clearWorktreeDrag
  } = runtime

  const runFrame = useCallback(
    (frameTime: number) => {
      pointerAutoscrollFrameIdRef.current = null
      const drag = worktreePointerDragRef.current
      const container = scrollRef.current
      const dragSession = session.worktreeDragSessionRef.current
      if (!drag?.active || !container || !dragSession) {
        cancelWorktreePointerAutoscroll()
        return
      }

      const previousFrameTime = pointerAutoscrollLastFrameTimeRef.current ?? frameTime
      pointerAutoscrollLastFrameTimeRef.current = frameTime
      const containerRect = container.getBoundingClientRect()
      keepListRect(drag.lifted, containerRect)
      const autoscroll = getWorktreeSidebarDragAutoscroll({
        point: { clientX: drag.currentX, clientY: drag.currentY },
        containerRect,
        scrollTop: container.scrollTop,
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
        elapsedMs: frameTime - previousFrameTime
      })
      if (autoscroll) {
        markScrollMovement()
        supersedeVirtualizedScrollAnchorRestore(container, autoscroll.scrollTop)
        container.scrollTop = autoscroll.scrollTop
        requestVirtualizedScrollAnchorRecord(container)
        if (!session.refreshWorktreeDragSession()) {
          clearWorktreeDrag()
          return
        }
        scheduleWorktreePointerDragFrame(drag)
      }

      pointerAutoscrollFrameIdRef.current = window.requestAnimationFrame(runFrame)
    },
    [
      cancelWorktreePointerAutoscroll,
      clearWorktreeDrag,
      markScrollMovement,
      pointerAutoscrollFrameIdRef,
      pointerAutoscrollLastFrameTimeRef,
      scheduleWorktreePointerDragFrame,
      scrollRef,
      session,
      worktreePointerDragRef
    ]
  )

  return useCallback(() => {
    if (pointerAutoscrollFrameIdRef.current !== null) {
      return
    }
    pointerAutoscrollLastFrameTimeRef.current = null
    pointerAutoscrollFrameIdRef.current = window.requestAnimationFrame(runFrame)
  }, [pointerAutoscrollFrameIdRef, pointerAutoscrollLastFrameTimeRef, runFrame])
}
