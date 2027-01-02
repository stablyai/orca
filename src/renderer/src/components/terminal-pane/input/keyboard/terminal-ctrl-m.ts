import { TUI_AGENT_CONFIG } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  resolvePaneTuiAgent,
  resolvePaneTuiAgentForPaneKey,
  type PaneKeyTuiAgentState,
  type PaneTuiAgentState
} from './terminal-pane-tui-agent'

/** Pane-scoped authority for agents that decode Ctrl+M CSI-u without active kitty flags (including in alt screen). */
export function hasCtrlMCsiUAuthorityForPane(
  state: PaneTuiAgentState,
  tabId: string,
  pane: { id: number; leafId: string } | undefined
): boolean {
  const agent = pane ? resolvePaneTuiAgent(state, tabId, pane) : null
  return agent !== null && TUI_AGENT_CONFIG[agent].ctrlMEncoding === 'csi-u'
}

/** Pane-key variant for surfaces without a live terminal pane handle (dashboard previews). */
export function hasCtrlMCsiUAuthorityForPaneKey(
  state: PaneKeyTuiAgentState,
  paneKey: string,
  terminalTitle?: string
): boolean {
  const agent = resolvePaneTuiAgentForPaneKey(state, paneKey, terminalTitle)
  return agent !== null && TUI_AGENT_CONFIG[agent].ctrlMEncoding === 'csi-u'
}
