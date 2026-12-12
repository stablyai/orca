import {
  canRevealRightSidebar,
  canShowRightSidebarForView
} from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import type { AppState } from '@/store/types'

const RIGHT_SIDEBAR_TOGGLE_ACTION = 'sidebar.right.toggle'

const RIGHT_SIDEBAR_ACTIONS = new Set<string>([
  RIGHT_SIDEBAR_TOGGLE_ACTION,
  'sidebar.explorer.toggle',
  'sidebar.search.toggle',
  'sidebar.sourceControl.toggle',
  'sidebar.checks.toggle',
  'sidebar.ports.toggle'
])

/** A built-in right sidebar action, whose availability follows the page. */
export function isRightSidebarAction(action: string): boolean {
  return RIGHT_SIDEBAR_ACTIONS.has(action)
}

/** Whether Orca's own handler declines this right sidebar action on the current page. */
export function isRightSidebarActionUnavailable(
  action: string,
  layout: { activeView: AppState['activeView']; creationLayoutActive: boolean }
): boolean {
  return action === RIGHT_SIDEBAR_TOGGLE_ACTION
    ? !canShowRightSidebarForView(layout.activeView)
    : !canRevealRightSidebar(layout)
}
