import { useCallback, useRef, type RefObject } from 'react'
import type { SidebarDragPreview } from '@/components/sidebar/worktree-list/drag/worktree-sidebar-pointer-drag-dom'
import { reachesWindowEdge } from '@/lib/workspace/ownership/floating-drag-row'
import { useWindowDropHighlightTracker } from '@/lib/workspace/ownership/window-drop'
import type { PointerCoordinates } from './tab-drag-pointer-constraints'
import { isTabDragData } from './tab-drag-data'
import { dropTabOutsideWindow, tabDropHighlightSource } from './tab-window-drop'

/** The overlay's own inline box says where the tab was picked up, so nothing is measured. */
function liftTab(
  preview: HTMLElement | null,
  start: PointerCoordinates
): SidebarDragPreview | undefined {
  const box = preview?.parentElement?.style
  if (!preview || !box) {
    return undefined
  }
  const [left, top, width, height] = [box.left, box.top, box.width, box.height].map(parseFloat)
  return { preview, offsetX: start.x - left, offsetY: start.y - top, left, width, height, scale: 1 }
}

/** Follows a dragged tab out of the window: its floating copy, and the outline on the window under it. */
export function useTabWindowDrag(): {
  setTabPreviewNode: (node: HTMLDivElement | null) => void
  /** A release now would move the tab to another window. */
  isTabOutsideRef: RefObject<boolean>
  followTab: (event: PointerEvent, data: unknown, start: PointerCoordinates) => void
  /** True when the release was outside; the floating copy then waits there until the move is answered. */
  dropTab: (event: PointerEvent, data: unknown) => boolean
  endTabFollow: () => void
} {
  const tracker = useWindowDropHighlightTracker()
  const previewRef = useRef<HTMLDivElement | null>(null)
  const liftedRef = useRef<SidebarDragPreview | undefined>(undefined)
  // Read once a drag: a resize cancels it. Null where there are no other windows to drop on.
  const viewportRef = useRef<{ width: number; height: number } | null | undefined>(undefined)
  const isTabOutsideRef = useRef(false)
  const reachedEdgeRef = useRef(false)
  const setTabPreviewNode = useCallback((node: HTMLDivElement | null): void => {
    previewRef.current = node
  }, [])
  const endTabFollow = useCallback((): void => {
    liftedRef.current = undefined
    viewportRef.current = undefined
    isTabOutsideRef.current = false
    reachedEdgeRef.current = false
    tracker.clear()
  }, [tracker])
  const followTab = useCallback(
    (event: PointerEvent, data: unknown, start: PointerCoordinates): void => {
      if (viewportRef.current === undefined) {
        viewportRef.current = window.api?.ownership?.dropTarget
          ? { width: window.innerWidth, height: window.innerHeight }
          : null
      }
      const viewport = viewportRef.current
      const { clientX: x, clientY: y } = event
      const outside =
        viewport !== null &&
        event.pointerType !== 'touch' &&
        !(x >= 0 && y >= 0 && x < viewport.width && y < viewport.height)
      isTabOutsideRef.current = outside
      const lifted = liftedRef.current ?? liftTab(previewRef.current, start)
      liftedRef.current = lifted
      // A tab well inside reorders and splits as always, at no extra cost.
      if (
        !outside &&
        !reachedEdgeRef.current &&
        !(viewport && lifted && reachesWindowEdge(event, lifted, viewport))
      ) {
        return
      }
      reachedEdgeRef.current = true
      if (!isTabDragData(data)) {
        // The tab was closed while it was dragged.
        endTabFollow()
        return
      }
      tracker.update(event, outside ? tabDropHighlightSource(data) : null, lifted)
    },
    [endTabFollow, tracker]
  )
  const dropTab = useCallback(
    (event: PointerEvent, data: unknown): boolean => {
      const drop = dropTabOutsideWindow(event, data)
      if (drop) {
        tracker.clear(drop)
      }
      return drop !== false
    },
    [tracker]
  )
  return { setTabPreviewNode, isTabOutsideRef, followTab, dropTab, endTabFollow }
}
