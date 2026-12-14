import { TUI_AGENT_CONFIG } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgentConfig } from '../../../../../../shared/agent-launch/catalog/tui-agent-config-types'
import { resolvePaneTuiAgent, type PaneTuiAgentState } from './terminal-pane-tui-agent'

export type CtrlDeleteEncoding = NonNullable<TuiAgentConfig['ctrlDeleteEncoding']>

type CtrlDeletePane = {
  id: number
  leafId: string
  terminal: { buffer: { active: { type: string } } }
}

export function resolveCtrlDeleteEncodingForPane(
  state: PaneTuiAgentState,
  tabId: string,
  pane: CtrlDeletePane | undefined
): CtrlDeleteEncoding | null {
  // Why: full-screen editors nested in an agent (Ctrl+G -> vim/nano) keep xterm's CSI 3;5~.
  if (!pane || pane.terminal.buffer.active.type === 'alternate') {
    return null
  }
  const agent = resolvePaneTuiAgent(state, tabId, pane)
  return agent ? (TUI_AGENT_CONFIG[agent].ctrlDeleteEncoding ?? null) : null
}
