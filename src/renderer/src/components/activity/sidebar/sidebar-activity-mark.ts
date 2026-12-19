export type SidebarActivityCounts = { attention: number; working: number }

export type SidebarActivityMark = 'attention' | 'working'

/** Needs You keeps the unread-blue dot; Working uses the yellow working glyph colour. */
export function sidebarActivityMark(counts: SidebarActivityCounts): SidebarActivityMark | null {
  if (counts.attention > 0) {
    return 'attention'
  }
  if (counts.working > 0) {
    return 'working'
  }
  return null
}

export const SIDEBAR_ACTIVITY_MARK_CLASS: Record<SidebarActivityMark, string> = {
  attention: 'bg-activity-bell-dot',
  working: 'bg-agent-working'
}
