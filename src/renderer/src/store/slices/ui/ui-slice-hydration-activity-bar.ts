import type {
  ActivityBarPosition,
  RightSidebarPlacement
} from '../../../../../shared/ui-chrome/ui-chrome-types'
import { preserveStringArrayIdentity } from './ui-slice-hydration-array-identity'
import { sanitizeRightSidebarPlacement } from './ui-slice-hydration-right-sidebar-placement'

// Any other value would hide the activity bar entirely, since the layout renders only Top or Side.
export function sanitizeActivityBarPosition(position: unknown): ActivityBarPosition {
  return position === 'side' ? 'side' : 'top'
}

export function sanitizeActivityBarArrangement(
  ui: {
    activityBarOrder?: unknown
    activityBarBotOrder?: unknown
    activityBarHidden?: unknown
    activityBarPosition?: unknown
    rightSidebarPlacement?: unknown
    rightSidebarTopShare?: unknown
  },
  current: {
    activityBarOrder: string[]
    activityBarBotOrder: string[]
    activityBarHidden: string[]
  }
): {
  activityBarOrder: string[]
  activityBarBotOrder: string[]
  activityBarHidden: string[]
  activityBarPosition: ActivityBarPosition
  rightSidebarPlacement: RightSidebarPlacement
  rightSidebarTopShare: number
} {
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
  return {
    // The right sidebar's placement is restored with its activity bar arrangement.
    ...sanitizeRightSidebarPlacement(ui),
    activityBarPosition: sanitizeActivityBarPosition(ui.activityBarPosition),
    activityBarOrder:
      preserveStringArrayIdentity(current.activityBarOrder, strings(ui.activityBarOrder)) ?? [],
    activityBarBotOrder:
      preserveStringArrayIdentity(current.activityBarBotOrder, strings(ui.activityBarBotOrder)) ??
      [],
    activityBarHidden:
      preserveStringArrayIdentity(current.activityBarHidden, strings(ui.activityBarHidden)) ?? []
  }
}
