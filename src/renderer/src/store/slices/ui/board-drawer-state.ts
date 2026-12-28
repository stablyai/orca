import type { AppStoreSet } from '../../types'
import type { UISlice } from './ui-slice-contract'

type BoardDrawerKey = 'agentDashboardDrawerOpen' | 'botDashboardDrawerOpen'

/** Both boards fill the same companion sheet: opening one closes the other. */
function boardDrawerState(
  key: BoardDrawerKey,
  open: boolean
): Partial<Record<BoardDrawerKey, boolean>> {
  return open
    ? { agentDashboardDrawerOpen: false, botDashboardDrawerOpen: false, [key]: true }
    : { [key]: false }
}

/** The Agent Dashboard's and the Bots board's sheet flags and setters. */
export function createBoardDrawerActions(set: AppStoreSet): Partial<UISlice> {
  return {
    agentDashboardDrawerOpen: false,
    setAgentDashboardDrawerOpen: (open) => set(boardDrawerState('agentDashboardDrawerOpen', open)),
    botDashboardDrawerOpen: false,
    setBotDashboardDrawerOpen: (open) => set(boardDrawerState('botDashboardDrawerOpen', open))
  }
}
