import type React from 'react'
import { useCallback, useEffect, useRef } from 'react'
import {
  commitGridViewSidebarDrop,
  endGridViewSidebarDrag,
  trackGridViewSidebarDrag
} from '@/lib/workspace/grid-view/grid-view-sidebar-drag'

// Below this a press stays a click (activate) or double-click (focus mode).
const DRAG_THRESHOLD_PX = 4

/** Dragging a cell's header moves the cell, through the same drop targets as a sidebar drag. */
export function useGridCellHeaderDrag(
  workspaceId: string
): (event: React.PointerEvent<HTMLElement>) => void {
  // A cell that unmounts mid-drag (grid closed, focus mode) cancels it: no listener may commit it later.
  const cancelRef = useRef<(() => void) | null>(null)
  useEffect(() => () => cancelRef.current?.(), [])
  return useCallback(
    (event) => {
      // The number badge and × keep their own clicks.
      if (
        event.button !== 0 ||
        (event.target instanceof Element && event.target.closest('button'))
      ) {
        return
      }
      const { clientX: startX, clientY: startY, pointerId } = event
      let dragging = false
      const stop = (): void => {
        cancelRef.current = null
        window.removeEventListener('pointermove', onMove, true)
        window.removeEventListener('pointerup', onUp, true)
        window.removeEventListener('pointercancel', onCancel, true)
        window.removeEventListener('keydown', onKey, true)
      }
      const onMove = (e: PointerEvent): void => {
        if (e.pointerId !== pointerId) {
          return
        }
        if (!dragging && Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_THRESHOLD_PX) {
          return
        }
        dragging = true
        e.preventDefault()
        trackGridViewSidebarDrag(e.clientX, e.clientY, workspaceId)
      }
      const onUp = (e: PointerEvent): void => {
        if (e.pointerId !== pointerId) {
          return
        }
        stop()
        if (dragging) {
          commitGridViewSidebarDrop(e.clientX, e.clientY, [workspaceId])
        }
      }
      const onCancel = (): void => {
        stop()
        endGridViewSidebarDrag()
      }
      const onKey = (e: KeyboardEvent): void => {
        if (e.key === 'Escape' && dragging) {
          e.preventDefault()
          e.stopPropagation()
          onCancel()
        }
      }
      cancelRef.current?.()
      cancelRef.current = onCancel
      window.addEventListener('pointermove', onMove, true)
      window.addEventListener('pointerup', onUp, true)
      window.addEventListener('pointercancel', onCancel, true)
      window.addEventListener('keydown', onKey, true)
    },
    [workspaceId]
  )
}
