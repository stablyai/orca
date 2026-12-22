import {
  RIGHT_SIDEBAR_TOP_SHARE_MAX,
  type RightSidebarPlacement
} from '../../../../../shared/ui-chrome/ui-chrome-types'

export function sanitizeRightSidebarPlacement(ui: {
  rightSidebarPlacement?: unknown
  rightSidebarTopShare?: unknown
}): { rightSidebarPlacement: RightSidebarPlacement; rightSidebarTopShare: number } {
  const { rightSidebarPlacement: placement, rightSidebarTopShare: share } = ui
  return {
    rightSidebarPlacement: placement === 'right' || placement === 'top' ? placement : 'auto',
    // A share above the drag's cap (an older build, a hand edit) is held to it.
    rightSidebarTopShare:
      typeof share === 'number' && share > 0 && share < 1
        ? Math.min(share, RIGHT_SIDEBAR_TOP_SHARE_MAX)
        : 0.5
  }
}
