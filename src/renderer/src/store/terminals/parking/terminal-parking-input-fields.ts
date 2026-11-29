import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { AppState } from '../../types'

export const SEAM_PARKING_TAB_FIELDS = [
  'terminalLayoutsByTabId',
  'ptyIdsByTabId',
  'lastKnownRelayPtyIdByTabId',
  'runtimePaneTitlesByTabId',
  'pendingStartupByTabId'
] as const

export const SEAM_PARKING_WORKSPACE_FIELDS = [
  'layoutByWorktree',
  'groupsByWorktree',
  'activeGroupIdByWorktree'
] as const

export type TerminalParkingInputs = Pick<
  AppState,
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
  | 'sleepingAgentSessionsByPaneKey'
  | (typeof SEAM_PARKING_TAB_FIELDS)[number]
  | (typeof SEAM_PARKING_WORKSPACE_FIELDS)[number]
> & {
  settings: Pick<GlobalSettings, 'terminalSshViewParking'> | null
}

export function captureTerminalParkingInputs(state: AppState): TerminalParkingInputs {
  return {
    tabsByWorktree: state.tabsByWorktree,
    unifiedTabsByWorktree: state.unifiedTabsByWorktree,
    layoutByWorktree: state.layoutByWorktree,
    groupsByWorktree: state.groupsByWorktree,
    activeGroupIdByWorktree: state.activeGroupIdByWorktree,
    terminalLayoutsByTabId: state.terminalLayoutsByTabId,
    ptyIdsByTabId: state.ptyIdsByTabId,
    lastKnownRelayPtyIdByTabId: state.lastKnownRelayPtyIdByTabId,
    runtimePaneTitlesByTabId: state.runtimePaneTitlesByTabId,
    pendingStartupByTabId: state.pendingStartupByTabId,
    sleepingAgentSessionsByPaneKey: state.sleepingAgentSessionsByPaneKey,
    // Narrow copy so the accepted snapshot never pins a replaced settings object.
    settings: state.settings && { terminalSshViewParking: state.settings.terminalSshViewParking }
  }
}

export function sameTerminalParkingInputs(
  previous: TerminalParkingInputs,
  state: AppState
): boolean {
  return (
    previous.tabsByWorktree === state.tabsByWorktree &&
    previous.unifiedTabsByWorktree === state.unifiedTabsByWorktree &&
    previous.layoutByWorktree === state.layoutByWorktree &&
    previous.groupsByWorktree === state.groupsByWorktree &&
    previous.activeGroupIdByWorktree === state.activeGroupIdByWorktree &&
    previous.terminalLayoutsByTabId === state.terminalLayoutsByTabId &&
    previous.ptyIdsByTabId === state.ptyIdsByTabId &&
    previous.lastKnownRelayPtyIdByTabId === state.lastKnownRelayPtyIdByTabId &&
    previous.runtimePaneTitlesByTabId === state.runtimePaneTitlesByTabId &&
    previous.pendingStartupByTabId === state.pendingStartupByTabId &&
    previous.sleepingAgentSessionsByPaneKey === state.sleepingAgentSessionsByPaneKey &&
    previous.settings?.terminalSshViewParking === state.settings?.terminalSshViewParking
  )
}
