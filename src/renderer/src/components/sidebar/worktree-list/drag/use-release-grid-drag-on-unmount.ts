import { useEffect, type RefObject } from 'react'
import { endGridViewSidebarDrag } from '@/lib/workspace/grid-view/grid-view-sidebar-drag'

/** A header unmounted mid-drag leaves no listener to end it; release the grid's drop overlay. */
export function useReleaseGridDragOnUnmount(dragSessionRef: RefObject<unknown>): void {
  useEffect(
    () => () => {
      if (dragSessionRef.current) {
        endGridViewSidebarDrag()
      }
    },
    [dragSessionRef]
  )
}
