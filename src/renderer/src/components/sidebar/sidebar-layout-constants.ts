import type { LeftSidebarPlacement } from '../../../../shared/ui-chrome/ui-chrome-types'

export const SIDEBAR_MIN_WIDTH = 220
export const SIDEBAR_MAX_WIDTH = 500

/** Top placement makes the sidebar a full-width band instead of the saved column width. */
export function sidebarColumnShellClassName(placement: LeftSidebarPlacement): string {
  return placement === 'top'
    ? 'relative flex h-full min-h-0 w-full flex-shrink-0 scrollbar-sleek-parent'
    : 'relative flex min-h-0 flex-shrink-0 scrollbar-sleek-parent'
}

export function sidebarContentShellClassName(placement: LeftSidebarPlacement): string {
  return placement === 'top'
    ? 'relative h-full min-h-0 w-full flex-shrink-0 bg-worktree-sidebar flex flex-col overflow-hidden'
    : 'relative min-h-0 flex-shrink-0 bg-worktree-sidebar flex flex-col overflow-hidden'
}
