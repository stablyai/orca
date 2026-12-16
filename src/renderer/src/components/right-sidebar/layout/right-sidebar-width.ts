import { RIGHT_SIDEBAR_SIZE_LIMITS } from '../../../../../shared/ui-chrome/sidebar-size'
import type { ActivityBarPosition } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { selectLeftColumnWidth } from '@/components/app-rail/app-rail-layout'

export const RIGHT_SIDEBAR_MIN_WIDTH = RIGHT_SIDEBAR_SIZE_LIMITS.right.minSize
/** The activity bar beside the panel when it sits on the side. */
export const RIGHT_SIDEBAR_SIDE_ACTIVITY_BAR_WIDTH = 40

export function selectRightSidebarActivityBarWidth(state: {
  activityBarPosition: ActivityBarPosition
}): number {
  return state.activityBarPosition === 'side' ? RIGHT_SIDEBAR_SIDE_ACTIVITY_BAR_WIDTH : 0
}

/** Window width the panel cannot take: its side activity bar plus the left column. */
export function selectRightSidebarOccupiedWidth(
  state: Parameters<typeof selectLeftColumnWidth>[0] & { activityBarPosition: ActivityBarPosition }
): number {
  return selectRightSidebarActivityBarWidth(state) + selectLeftColumnWidth(state)
}
