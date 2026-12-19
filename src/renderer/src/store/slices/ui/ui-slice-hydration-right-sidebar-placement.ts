import type { RightSidebarPlacement } from '../../../../../shared/ui-chrome/ui-chrome-types'

export function sanitizeRightSidebarPlacement(ui: {
  rightSidebarPlacement?: unknown
  rightSidebarTopShare?: unknown
}): { rightSidebarPlacement: RightSidebarPlacement; rightSidebarTopShare: number } {
  const { rightSidebarPlacement: placement, rightSidebarTopShare: share } = ui
  return {
    rightSidebarPlacement: placement === 'right' || placement === 'top' ? placement : 'auto',
    rightSidebarTopShare: typeof share === 'number' && share > 0 && share < 1 ? share : 0.5
  }
}
