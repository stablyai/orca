import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'

/** The chat a row can move to Done: its own, not a sub-agent's or one working for another agent. */
export function agentRowDoneChatId(
  agent: Pick<DashboardAgentRow, 'paneKey' | 'rowSource' | 'entry' | 'lineage'>
): string | null {
  return agent.rowSource === 'subagent' || agent.lineage?.depth === 1 || agent.entry.orchestration
    ? null
    : chatPaneKeySessionId(agent.paneKey)
}
