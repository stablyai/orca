import type { ActiveRightSidebarTab, ActivityBarPosition } from '#shared/ui-chrome/ui-chrome-types'
import { selectLeftColumnWidth } from '@/components/app-rail/app-rail-layout'

export const RIGHT_SIDEBAR_MIN_WIDTH = 220
/** Kept for the chat, terminal or editor between the two sidebars. */
const RIGHT_SIDEBAR_MIN_NON_SIDEBAR_AREA = 320
const RIGHT_SIDEBAR_ABSOLUTE_FALLBACK_MAX_WIDTH = 2000
/** The activity bar beside the panel when it sits on the side. */
const RIGHT_SIDEBAR_SIDE_ACTIVITY_BAR_WIDTH = 40

/** `occupiedWidth` is what else takes window width: the left column and a side activity bar. */
export function computeMaxRightSidebarPanelWidth(
  windowWidth: number | null | undefined,
  occupiedWidth: number
): number {
  if (typeof windowWidth !== 'number' || !Number.isFinite(windowWidth)) {
    return RIGHT_SIDEBAR_ABSOLUTE_FALLBACK_MAX_WIDTH
  }

  return Math.max(
    RIGHT_SIDEBAR_MIN_WIDTH,
    windowWidth - RIGHT_SIDEBAR_MIN_NON_SIDEBAR_AREA - occupiedWidth
  )
}

export function clampRightSidebarPanelWidth(
  width: number,
  windowWidth: number | null | undefined,
  occupiedWidth: number
): number {
  return Math.min(
    computeMaxRightSidebarPanelWidth(windowWidth, occupiedWidth),
    Math.max(RIGHT_SIDEBAR_MIN_WIDTH, width)
  )
}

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

/** The width saved for one panel; a panel never sized yet falls back to the shared width. */
export function selectRightSidebarPanelWidth(
  state: {
    rightSidebarWidth: number
    rightSidebarWidthByPanel?: Readonly<Record<string, number>>
  },
  panel: ActiveRightSidebarTab
): number {
  return state.rightSidebarWidthByPanel?.[panel] ?? state.rightSidebarWidth
}
