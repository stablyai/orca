import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { classifyWindowDropRelease } from '@/lib/workspace/ownership/window-drop'
import { matchesDragPointerEnd, matchesDragPointerMove } from './drag-pointer-match'
import type { UseProjectGroupHeaderDragArgs } from './project-group-header-drag-contract'
import { useProjectGroupHeaderDrag } from './project-group-header-drag'
import {
  createSidebarDragPreview,
  updateSidebarDragPreviewPosition
} from './worktree-sidebar-pointer-drag-dom'

type FloatingDrag = {
  draggedCount: number
  hideBadgeInLocalWindow: boolean
  badge?: HTMLElement | null
  sourceRow: HTMLElement
  pointer: { pointerX: number; pointerY: number }
  shown: ReturnType<typeof createSidebarDragPreview> | null
  release: () => void
}

function isPointerOutsideWindow(pointer: { pointerX: number; pointerY: number }): boolean {
  return (
    classifyWindowDropRelease({
      clientX: pointer.pointerX,
      clientY: pointer.pointerY,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight
    }) !== 'local'
  )
}

function positionPreview(floating: FloatingDrag): boolean {
  const outside = isPointerOutsideWindow(floating.pointer)
  if (!floating.shown) {
    return outside
  }
  const { badge, hideBadgeInLocalWindow, pointer } = floating
  if (badge && hideBadgeInLocalWindow) {
    // Inside the window without folders only the grabbed row reorders; outside, all selected items move.
    const display = outside ? '' : 'none'
    if (badge.style.display !== display) {
      badge.style.display = display
    }
  }
  updateSidebarDragPreviewPosition({ ...floating.shown, ...pointer })
  return outside
}

/** A header drag that carries a floating copy of its row, as workspace rows do, with the others sliding open. */
export function useFloatingProjectGroupHeaderDrag(
  args: Omit<UseProjectGroupHeaderDragArgs, 'floatingPreview' | 'onPromote'>
) {
  const floatingRef = useRef<FloatingDrag | null>(null)
  const [outsideWindow, setOutsideWindow] = useState(false)
  const [grabbedHeight, setGrabbedHeight] = useState(48)

  const mountPreview = useCallback((floating: FloatingDrag) => {
    if (floating.shown) {
      return
    }
    floating.shown = createSidebarDragPreview({
      sourceRow: floating.sourceRow,
      ...floating.pointer,
      draggedCount: floating.draggedCount
    })
    if (floating.shown.height > 0) {
      setGrabbedHeight(Math.round(floating.shown.height))
    }
    if (floating.draggedCount > 1 && floating.hideBadgeInLocalWindow) {
      floating.badge = floating.shown.preview.querySelector<HTMLElement>(
        '[data-worktree-sidebar-drag-count]'
      )
    }
    setOutsideWindow(positionPreview(floating))
  }, [])

  const onPromote = useCallback(
    (_groupId: string, pointer: { clientX: number; clientY: number }) => {
      const floating = floatingRef.current
      if (!floating) {
        return
      }
      floating.pointer = { pointerX: pointer.clientX, pointerY: pointer.clientY }
      // Measure and clone while sourceRow is still connected, before lifted rows leave the list.
      mountPreview(floating)
    },
    [mountPreview]
  )

  const drag = useProjectGroupHeaderDrag({ ...args, floatingPreview: true, onPromote })
  const { onHandlePointerDown } = drag
  const draggingGroupId = drag.state.draggingGroupId
  useEffect(() => {
    const floating = floatingRef.current
    if (draggingGroupId === null) {
      setOutsideWindow(false)
      if (floating?.shown) {
        floating.shown.preview.remove()
        floating.shown = null
        floating.badge = null
      }
      return
    }
    if (!floating) {
      return
    }
    mountPreview(floating)
    return () => {
      floating.shown?.preview.remove()
      floating.shown = null
      floating.badge = null
    }
  }, [draggingGroupId, mountPreview])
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
        const outside = positionPreview(floating)
        if (floating.shown) {
          setOutsideWindow((prev) => (prev === outside ? prev : outside))
        }
      }
      const release = (end?: PointerEvent): void => {
        if (end && !matchesDragPointerEnd(session, end)) {
          return
        }
        floating.shown?.preview.remove()
        floating.shown = null
        floating.badge = null
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', release)
        window.removeEventListener('pointercancel', release)
      }
      const floating: FloatingDrag = {
        draggedCount,
        hideBadgeInLocalWindow: draggedCount > 1 && hideBadgeInLocalWindow,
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
    outsideWindow,
    grabbedHeight,
    onHandlePointerDown: onFloatingHandlePointerDown
  }
}
