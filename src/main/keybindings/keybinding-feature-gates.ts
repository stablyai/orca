import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { KeybindingActionId } from '../../shared/keybindings/types'
import { isWorkspaceBoardAvailable } from '../../shared/settings/workspace-board-availability'

const NO_UNAVAILABLE_ACTIONS: readonly KeybindingActionId[] = []
const AGENT_DASHBOARD_OFF: readonly KeybindingActionId[] = ['dashboard.toggle']
const WORKSPACE_BOARD_OFF: readonly KeybindingActionId[] = ['workspace.openBoard']
const BOTH_OFF: readonly KeybindingActionId[] = ['dashboard.toggle', 'workspace.openBoard']

/** Actions whose feature is switched off: their saved chords stay stored but must not claim keys. */
export function getUnavailableKeybindingActionIds(
  settings:
    | Pick<GlobalSettings, 'experimentalAgentDashboardPopout' | 'workspaceBoardAvailable'>
    | null
    | undefined
): readonly KeybindingActionId[] {
  const dashboardOff = settings?.experimentalAgentDashboardPopout !== true
  // A new profile has no Workspace board, so a chord synced or restored from elsewhere falls through.
  const boardOff = !isWorkspaceBoardAvailable(settings)
  if (dashboardOff) {
    return boardOff ? BOTH_OFF : AGENT_DASHBOARD_OFF
  }
  return boardOff ? WORKSPACE_BOARD_OFF : NO_UNAVAILABLE_ACTIONS
}
