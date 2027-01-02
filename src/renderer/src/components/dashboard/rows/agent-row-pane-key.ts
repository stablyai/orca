import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'

/** The terminal pane a row shows; a subagent row has none of its own and shows its parent's. */
export function agentRowTerminalPaneKey(
  agent: Pick<DashboardAgentRow, 'paneKey' | 'rowSource' | 'activationPaneKey'>
): string | undefined {
  return agent.rowSource === 'subagent' ? agent.activationPaneKey : agent.paneKey
}
