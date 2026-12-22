import { useEffect, useMemo, useRef } from 'react'
import type { WindowDrop } from '@/lib/workspace/ownership/window-drop-answer'
import {
  isOutsideDropWindow,
  useWindowDropHighlightTracker,
  type WindowDropHighlightSource
} from '@/lib/workspace/ownership/window-drop'
import type { DragPoint } from './project-group-header-drag-contract'
import {
  createSidebarDragPreview,
  updateSidebarDragPreviewPosition,
  type SidebarDragPreview
} from './worktree-sidebar-pointer-drag-dom'

type HeaderDrag = {
  readonly handleEl: HTMLElement
  readonly startX: number
  readonly startY: number
}

/** The window drop tracker for header drags. A header without its own lifted row reorders in place,
 *  so a floating copy is made for it and shows only outside this window. */
export function useHeaderDropHighlight() {
  const tracker = useWindowDropHighlightTracker()
  const copyRef = useRef<SidebarDragPreview | null>(null)
  useEffect(() => () => copyRef.current?.preview.remove(), [])
  return useMemo(
    () => ({
      update: (
        event: PointerEvent,
        source: WindowDropHighlightSource,
        lifted: SidebarDragPreview | HeaderDrag | undefined
      ) => {
        if (!lifted || 'preview' in lifted) {
          tracker.update(event, source, lifted)
          return
        }
        // Made on the first move: scrolling can unmount the header before the pointer leaves.
        const copy =
          copyRef.current ??
          createSidebarDragPreview({
            sourceRow: lifted.handleEl,
            pointerX: lifted.startX,
            pointerY: lifted.startY,
            draggedCount: 1
          })
        copyRef.current = copy
        const { clientX: pointerX, clientY: pointerY } = event
        const outside = isOutsideDropWindow(pointerX, pointerY)
        copy.preview.style.setProperty('display', outside ? '' : 'none')
        updateSidebarDragPreviewPosition({ ...copy, pointerX, pointerY })
        tracker.update(event, source, outside ? copy : undefined)
      },
      clear: (drop?: WindowDrop) => {
        tracker.clear(drop)
        copyRef.current?.preview.remove()
        copyRef.current = null
      }
    }),
    [tracker]
  )
}

/** Where a header drag scrolls its list from: nowhere while the pointer is outside this window. */
export function headerScrollPoint({ clientX, clientY }: DragPoint, listX: number): DragPoint {
  return { clientX: isOutsideDropWindow(clientX, clientY) ? -Infinity : listX, clientY }
}
