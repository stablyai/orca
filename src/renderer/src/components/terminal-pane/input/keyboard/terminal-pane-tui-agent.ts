import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { resolveExplicitTerminalTitleAgentType } from '../../../../../../shared/agent-status/title/terminal-title-agent-type'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { readLiveRuntimePaneTitle } from '@/store/keyed-subscriptions/live-tab-title-store'
import type { AppState } from '@/store/types'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'

export type PaneTuiAgentState = Pick<AppState, 'runtimePaneTitlesByTabId'> & {
  paneForegroundAgentByPaneKey: Record<string, PaneForegroundAgentEntry | undefined>
  agentLaunchConfigByPaneKey: Record<string, { identity: { agentType?: AgentType } } | undefined>
}

/** Resolves only pane-keyed evidence; shell or revoked process proof vetoes launch and title identity. */
export function resolvePaneTuiAgent(
  state: PaneTuiAgentState,
  tabId: string,
  pane: { id: number; leafId: string }
): TuiAgent | null {
  const paneKey = makePaneKey(tabId, pane.leafId)
  const foreground = state.paneForegroundAgentByPaneKey[paneKey]
  if (foreground?.shellForeground === true || foreground?.routingRevoked === true) {
    return null
  }
  const title = readLiveRuntimePaneTitle(state.runtimePaneTitlesByTabId, tabId, pane.id)
  const agent =
    foreground?.agent ??
    state.agentLaunchConfigByPaneKey[paneKey]?.identity.agentType ??
    (title ? resolveExplicitTerminalTitleAgentType(title) : null)
  return isTuiAgent(agent) ? agent : null
}
