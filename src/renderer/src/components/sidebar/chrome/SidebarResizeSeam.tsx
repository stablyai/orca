import React from 'react'
import { cn } from '@/lib/class-names'

// Why: start on the divider pixel so pointing at the visible seam resizes instead of scrolling the list.
// No wider than the terminal's own padding, or it lies on the first column and eats its clicks.
export const WORKTREE_SIDEBAR_RESIZE_HANDLE_CLASS_NAME =
  'peer absolute -right-1 top-0 z-20 h-full w-1 cursor-col-resize'
// Why: an open drawer covers the outer side of the seam, so keep the inner overlap wide enough to grab.
const WORKTREE_SIDEBAR_RESIZE_HANDLE_UNDER_DRAWER_CLASS_NAME = '-right-1.5 w-3'

export function SidebarResizeSeam({
  drawerCoversSeam,
  onResizeStart
}: {
  drawerCoversSeam: boolean
  onResizeStart: (event: React.MouseEvent) => void
}): React.JSX.Element {
  return (
    <div
      data-sidebar-resize-handle=""
      // No highlight on hover or drag: the resize cursor is the only cue.
      className={cn(
        WORKTREE_SIDEBAR_RESIZE_HANDLE_CLASS_NAME,
        drawerCoversSeam && WORKTREE_SIDEBAR_RESIZE_HANDLE_UNDER_DRAWER_CLASS_NAME
      )}
      onMouseDown={onResizeStart}
    />
  )
}
