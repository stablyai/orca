type BoardDrawerKey = 'agentDashboardDrawerOpen' | 'botDashboardDrawerOpen'

/** Both boards fill the same companion sheet: opening one closes the other. */
export function boardDrawerState(
  key: BoardDrawerKey,
  open: boolean
): Partial<Record<BoardDrawerKey, boolean>> {
  return open
    ? { agentDashboardDrawerOpen: false, botDashboardDrawerOpen: false, [key]: true }
    : { [key]: false }
}
