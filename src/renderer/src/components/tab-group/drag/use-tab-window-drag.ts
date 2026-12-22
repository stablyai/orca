import { useCallback, useRef } from 'react'
import type { SidebarDragPreview } from '@/components/sidebar/worktree-list/drag/worktree-sidebar-pointer-drag-dom'
import {
  isOutsideDropWindow,
  useWindowDropHighlightTracker
} from '@/lib/workspace/ownership/window-drop'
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
  followTab: (event: PointerEvent, data: unknown, start: PointerCoordinates) => void
  /** True when the release was outside; the floating copy then waits there until the move is answered. */
  dropTab: (event: PointerEvent, data: unknown) => boolean
  endTabFollow: () => void
} {
  const tracker = useWindowDropHighlightTracker()
  const previewRef = useRef<HTMLDivElement | null>(null)
  const liftedRef = useRef<SidebarDragPreview | undefined>(undefined)
  const setTabPreviewNode = useCallback((node: HTMLDivElement | null): void => {
    previewRef.current = node
  }, [])
  const endTabFollow = useCallback((): void => {
    liftedRef.current = undefined
    tracker.clear()
  }, [tracker])
  const followTab = useCallback(
    (event: PointerEvent, data: unknown, start: PointerCoordinates): void => {
      if (!isTabDragData(data)) {
        // The tab was closed while it was dragged.
        endTabFollow()
        return
      }
      if (!liftedRef.current) {
        liftedRef.current = liftTab(previewRef.current, start)
      }
      // Inside the window a tab reorders and splits as always; its copy is made only once it leaves.
      const outside = isOutsideDropWindow(event.clientX, event.clientY)
      tracker.update(event, tabDropHighlightSource(data), outside ? liftedRef.current : undefined)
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
  return { setTabPreviewNode, followTab, dropTab, endTabFollow }
}
