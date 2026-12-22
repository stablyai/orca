import type { StoreApi } from 'zustand'
import type { TopLevelView } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { AppState } from '../../types'

/** Sidebar companion drawers belong to the page they opened on; returning to Workspaces keeps them. */
export function isPageNavigation(previous: TopLevelView, next: TopLevelView): boolean {
  return next !== previous && next !== 'terminal'
}

/** Observes every activeView write (actions, close*Page, history replay). Call once from the store's state creator. */
export function installPageNavigationClosesAgentDrawer(
  api: Pick<StoreApi<AppState>, 'setState' | 'subscribe'>
): void {
  api.subscribe((state, previous) => {
    if (state.agentDashboardDrawerOpen && isPageNavigation(previous.activeView, state.activeView)) {
      api.setState({ agentDashboardDrawerOpen: false })
    }
  })
}
