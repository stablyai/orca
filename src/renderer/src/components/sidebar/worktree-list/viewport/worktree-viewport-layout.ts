import type { CSSProperties } from 'react'
import type { VirtualizedWorktreeViewportProps } from './viewport-props'
import { SIDEBAR_PROJECTS_MIN_LIST_HEIGHT } from '../../../../../../shared/sidebar-bots-height'

export const WORKTREE_SIDEBAR_SCROLL_STYLE: CSSProperties = {
  // TanStack Virtual owns scroll correction; browser anchoring fights it.
  overflowAnchor: 'none'
}

export function worktreeViewportContainerLayout(
  {
    contentSized,
    workspaceSection
  }: Pick<VirtualizedWorktreeViewportProps, 'contentSized' | 'workspaceSection'>,
  virtualizer: { getTotalSize(): number }
) {
  const contentHeight = virtualizer.getTotalSize()
  return {
    'data-sidebar-workspace-section': workspaceSection ?? 'projects',
    'data-contextual-tour-target': workspaceSection === 'chats' ? undefined : 'workspace-list',
    className: !contentSized ? 'relative min-h-0 flex-1' : 'relative min-h-0 flex-initial',
    // Include the scroller's pt-px above its virtual content.
    style: !contentSized
      ? undefined
      : {
          height: Math.ceil(contentHeight) + 1,
          minHeight: Math.min(Math.ceil(contentHeight) + 1, SIDEBAR_PROJECTS_MIN_LIST_HEIGHT)
        }
  }
}

export const EMPTY_DRAG_UNITS_BY_ROW: ReadonlyMap<number, { identity: string }> = new Map()
