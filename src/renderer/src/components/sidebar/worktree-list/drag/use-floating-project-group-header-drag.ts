import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { isOutsideDropWindow } from '@/lib/workspace/ownership/window-drop'
import { matchesDragPointerEnd, matchesDragPointerMove } from './drag-pointer-match'
import type { UseProjectGroupHeaderDragArgs } from './project-group-header-drag-contract'
import { useProjectGroupHeaderDrag } from './project-group-header-drag'
import {
  createSidebarDragPreview,
  updateSidebarDragPreviewPosition
} from '@/lib/dom/worktree-sidebar-pointer-drag-dom'

type FloatingDrag = {
  draggedCount: number
  hideBadgeInLocalWindow: boolean
  badge?: HTMLElement | null
  sourceRow: HTMLElement
  /** Where in its row the pointer took hold. */
  grab: { x: number; y: number }
  pointer: { pointerX: number; pointerY: number }
  shown: ReturnType<typeof createSidebarDragPreview> | null
  release: () => void
}

function positionPreview(floating: FloatingDrag) {
  if (!floating.shown) {
    return
  }
  const { badge, hideBadgeInLocalWindow, pointer } = floating
  if (badge && hideBadgeInLocalWindow) {
    // Inside the window without folders only the grabbed row reorders; outside, all selected items move.
    const display = isOutsideDropWindow(pointer.pointerX, pointer.pointerY) ? '' : 'none'
    if (badge.style.display !== display) {
      badge.style.display = display
    }
  }
  updateSidebarDragPreviewPosition({ ...floating.shown, ...pointer })
}

/** A header drag that carries a floating copy of its row, as workspace rows do, with the others sliding open. */
export function useFloatingProjectGroupHeaderDrag(
  args: Omit<UseProjectGroupHeaderDragArgs, 'floatingPreview' | 'getLiftedRow'>
) {
  const floatingRef = useRef<FloatingDrag | null>(null)
  const getLiftedRow = useCallback(() => floatingRef.current?.shown ?? undefined, [])
  const drag = useProjectGroupHeaderDrag({ ...args, floatingPreview: true, getLiftedRow })
  const { onHandlePointerDown } = drag
  const draggingGroupId = drag.state.draggingGroupId
  useEffect(() => {
    const floating = floatingRef.current
    if (draggingGroupId === null || !floating) {
      return
    }
    // By now the other dragged rows may have left the list and moved this one.
    const { sourceRow, grab } = floating
    const box = sourceRow.getBoundingClientRect()
    floating.shown = createSidebarDragPreview({
      sourceRow,
      pointerX: box.left + grab.x,
      pointerY: box.top + grab.y,
      draggedCount: floating.draggedCount
    })
    if (floating.hideBadgeInLocalWindow) {
      floating.badge = floating.shown.preview.querySelector<HTMLElement>(
        '[data-worktree-sidebar-drag-count]'
      )
    }
    positionPreview(floating)
    return () => {
      floating.shown?.preview.remove()
      floating.shown = null
      floating.badge = null
    }
  }, [draggingGroupId])
  useEffect(() => () => floatingRef.current?.release(), [])
  const onFloatingHandlePointerDown = useCallback(
    (
      event: ReactPointerEvent<HTMLElement>,
      groupId: string,
      draggedCount = 1,
      hideBadgeInLocalWindow = false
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
      const box = event.currentTarget.getBoundingClientRect()
      const floating: FloatingDrag = {
        draggedCount,
        hideBadgeInLocalWindow: draggedCount > 1 && hideBadgeInLocalWindow,
        sourceRow: event.currentTarget,
        grab: { x: event.clientX - box.left, y: event.clientY - box.top },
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
