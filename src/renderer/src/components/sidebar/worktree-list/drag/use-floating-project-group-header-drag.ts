import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { matchesDragPointerEnd, matchesDragPointerMove } from './drag-pointer-match'
import type { UseProjectGroupHeaderDragArgs } from './project-group-header-drag-contract'
import { useProjectGroupHeaderDrag } from './project-group-header-drag'
import type { SidebarDragPreviewPillSpec } from './sidebar-drag-preview-pill-dom'
import {
  createSidebarDragPreview,
  updateSidebarDragPreviewPosition
} from './worktree-sidebar-pointer-drag-dom'

type FloatingDrag = {
  draggedCount: number
  sourceRow: HTMLElement
  pill?: SidebarDragPreviewPillSpec
  pointer: { pointerX: number; pointerY: number }
  shown: ReturnType<typeof createSidebarDragPreview> | null
  release: () => void
}

function positionPreview(floating: FloatingDrag) {
  if (!floating.shown) {
    return
  }
  updateSidebarDragPreviewPosition({ ...floating.shown, ...floating.pointer })
}

/** A header drag that carries a floating pill preview of its row(s), with the others sliding open. */
export function useFloatingProjectGroupHeaderDrag(
  args: Omit<UseProjectGroupHeaderDragArgs, 'floatingPreview'>
) {
  const drag = useProjectGroupHeaderDrag({ ...args, floatingPreview: true })
  const floatingRef = useRef<FloatingDrag | null>(null)
  const { onHandlePointerDown } = drag
  const draggingGroupId = drag.state.draggingGroupId
  useEffect(() => {
    const floating = floatingRef.current
    if (draggingGroupId === null || !floating) {
      return
    }
    // Drawn where the drag began moving, then it follows the pointer.
    floating.shown = createSidebarDragPreview({
      sourceRow: floating.sourceRow,
      pill: floating.pill,
      ...floating.pointer,
      draggedCount: floating.draggedCount
    })
    positionPreview(floating)
    return () => {
      floating.shown?.preview.remove()
      floating.shown = null
    }
  }, [draggingGroupId])
  useEffect(() => () => floatingRef.current?.release(), [])
  const onFloatingHandlePointerDown = useCallback(
    (
      event: ReactPointerEvent<HTMLElement>,
      groupId: string,
      draggedCount = 1,
      pill?: SidebarDragPreviewPillSpec
    ) => {
      const session = onHandlePointerDown(event, groupId)
      if (!session) {
        return null
      }
      floatingRef.current?.release()
      const onMove = (move: PointerEvent): void => {
        if (!matchesDragPointerMove(session, move)) {
          return
        }
        floating.pointer = { pointerX: move.clientX, pointerY: move.clientY }
        positionPreview(floating)
      }
      const release = (end?: PointerEvent): void => {
        if (end && !matchesDragPointerEnd(session, end)) {
          return
        }
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', release)
        window.removeEventListener('pointercancel', release)
      }
      const floating: FloatingDrag = {
        draggedCount,
        sourceRow: event.currentTarget,
        pill,
        pointer: { pointerX: event.clientX, pointerY: event.clientY },
        shown: null,
        release
      }
      floatingRef.current = floating
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', release)
      window.addEventListener('pointercancel', release)
      return session
    },
    [onHandlePointerDown]
  )
  return {
    state: drag.state,
    sessionRef: drag.sessionRef,
    onHandlePointerDown: onFloatingHandlePointerDown
  }
}
