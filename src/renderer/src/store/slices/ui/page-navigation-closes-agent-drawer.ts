import type { TopLevelView } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { ChunkedStoreApi } from '../../create-chunked-store'
import type { AppState } from '../../types'

/** Sidebar companion drawers belong to the page they opened on; returning to Workspaces keeps them. */
export function isPageNavigation(previous: TopLevelView, next: TopLevelView): boolean {
  return next !== previous && next !== 'terminal'
}

/**
 * Observes every activeView write (actions, close*Page, history replay). Call once from the store's state creator.
 * Collapsing the sidebar closes the drawer too: an auto-hidden list stays mounted, and an open drawer would hold it out.
 */
export function installPageNavigationClosesAgentDrawer(
  api: Pick<ChunkedStoreApi<AppState>, 'setState' | 'subscribeKeys'>
): void {
  api.subscribeKeys(['activeView', 'sidebarOpen'], (state, previous) => {
    const collapsed = previous.sidebarOpen && !state.sidebarOpen
    if (
      state.agentDashboardDrawerOpen &&
      (collapsed || isPageNavigation(previous.activeView, state.activeView))
    ) {
      api.setState({ agentDashboardDrawerOpen: false })
    }
  })
}
