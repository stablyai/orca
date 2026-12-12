import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TerminalAgent } from '../../../../../shared/agent-status/identity/terminal-agent'

export type NativeChatLeafTitlePane = {
  id: number
  leafId: string
}

export type NativeChatLeafTitleAgentInput = {
  leafId: string | null
  panes: readonly NativeChatLeafTitlePane[]
  paneAgents: Readonly<Record<number, TerminalAgent | null>>
  tabAgent: TerminalAgent | null
}

export function resolveNativeChatLeafTitleAgent({
  leafId,
  panes,
  paneAgents,
  tabAgent
}: NativeChatLeafTitleAgentInput): TuiAgent | null {
  if (!leafId) {
    return null
  }
  const targetPane = panes.find((pane) => pane.leafId === leafId)
  const paneAgent = targetPane ? paneAgents[targetPane.id] : null
  if (paneAgent) {
    return isTuiAgent(paneAgent) ? paneAgent : null
  }
  // Use the tab title only without sibling leaves, whose focus it may lag.
  if (panes.length > 1) {
    return null
  }
  return isTuiAgent(tabAgent) ? tabAgent : null
}
