import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  isTuiAgent,
  TUI_AGENT_CONFIG
} from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgentConfig } from '../../../../../../shared/agent-launch/catalog/tui-agent-config-types'
import { resolveExplicitTerminalTitleAgentType } from '../../../../../../shared/agent-status/title/terminal-title-agent-type'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { readLiveRuntimePaneTitle } from '@/store/keyed-subscriptions/live-tab-title-store'
import type { AppState } from '@/store/types'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'

export type CtrlDeleteEncoding = NonNullable<TuiAgentConfig['ctrlDeleteEncoding']>

type CtrlDeletePaneState = Pick<AppState, 'runtimePaneTitlesByTabId'> & {
  paneForegroundAgentByPaneKey: Record<string, PaneForegroundAgentEntry | undefined>
  agentLaunchConfigByPaneKey: Record<string, { identity: { agentType?: AgentType } } | undefined>
}

type CtrlDeletePane = {
  id: number
  leafId: string
  terminal: { buffer: { active: { type: string } } }
}

/** Resolves only pane-keyed evidence; shell or revoked process proof vetoes launch and title identity. */
export function resolveCtrlDeleteEncodingForPane(
  state: CtrlDeletePaneState,
  tabId: string,
  pane: CtrlDeletePane | undefined
): CtrlDeleteEncoding | null {
  // Why: full-screen editors nested in an agent (Ctrl+G -> vim/nano) keep xterm's CSI 3;5~.
  if (!pane || pane.terminal.buffer.active.type === 'alternate') {
    return null
  }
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
  return isTuiAgent(agent) ? (TUI_AGENT_CONFIG[agent].ctrlDeleteEncoding ?? null) : null
}
