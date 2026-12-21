import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { matchesDragPointerEnd, matchesDragPointerMove } from './drag-pointer-match'
import type { UseProjectGroupHeaderDragArgs } from './project-group-header-drag-contract'
import { useProjectGroupHeaderDrag } from './project-group-header-drag'
import {
  createSidebarDragPreview,
  updateSidebarDragPreviewPosition
} from './worktree-sidebar-pointer-drag-dom'

type FloatingDrag = {
  draggedCount: number
  hideBadgeBounds?: DOMRect
  badge?: HTMLElement | null
  sourceRow: HTMLElement
  pointer: { pointerX: number; pointerY: number }
  shown: ReturnType<typeof createSidebarDragPreview> | null
  release: () => void
}

function positionPreview(floating: FloatingDrag) {
  if (!floating.shown) {
    return
  }
  const { badge, hideBadgeBounds: bounds, pointer } = floating
  if (badge && bounds) {
    // Inside the list without folders only the grabbed row reorders; outside, all selected items move.
    const inside =
      pointer.pointerX >= bounds.left &&
      pointer.pointerX < bounds.right &&
      pointer.pointerY >= 0 &&
      pointer.pointerY < window.innerHeight
    const display = inside ? 'none' : ''
    if (badge.style.display !== display) {
      badge.style.display = display
    }
  }
  updateSidebarDragPreviewPosition({ ...floating.shown, ...pointer })
}

/** A header drag that carries a floating copy of its row, as workspace rows do, with the others sliding open. */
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
      ...floating.pointer,
      draggedCount: floating.draggedCount
    })
    if (floating.draggedCount > 1 && floating.hideBadgeBounds) {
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
      hideBadgeInsideScope: HTMLElement | null = null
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
        hideBadgeBounds:
          draggedCount > 1 ? hideBadgeInsideScope?.getBoundingClientRect() : undefined,
        sourceRow: event.currentTarget,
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
