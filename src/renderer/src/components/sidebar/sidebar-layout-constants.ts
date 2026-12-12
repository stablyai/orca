import type { Modifier } from '@dnd-kit/core'

export const SIDEBAR_MIN_WIDTH = 220
export const SIDEBAR_MAX_WIDTH = 500

/** Keeps a dragged section preview inside the sidebar while the pointer moves sideways outside it. */
export const sidebarSectionDragModifiers: Modifier[] = [
  ({ draggingNodeRect, scrollableAncestorRects: [viewport], transform }) => ({
    ...transform,
    x: 0,
    y:
      draggingNodeRect && viewport
        ? Math.max(
            viewport.top - draggingNodeRect.top,
            Math.min(transform.y, viewport.bottom - draggingNodeRect.bottom)
          )
        : transform.y
  })
]

// Why: start on the divider pixel so pointing at the visible seam resizes instead of scrolling the list.
export const WORKTREE_SIDEBAR_RESIZE_HANDLE_CLASS_NAME =
  'peer absolute -right-[9px] top-0 z-20 h-full w-[9px] cursor-col-resize'
// Why: an open drawer covers the outer side of the seam, so keep the inner overlap wide enough to grab.
export const WORKTREE_SIDEBAR_RESIZE_HANDLE_UNDER_DRAWER_CLASS_NAME = '-right-1.5 w-3'
