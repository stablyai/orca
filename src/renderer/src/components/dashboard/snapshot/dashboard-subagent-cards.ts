import type { DashboardCardSubagent } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { nonEmpty } from './dashboard-card-labels'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { dashboardCardDotState } from '@/store/slices/agent-status/projection/dashboard-row-bucket'

/** Nest terminal-less subagents on the card of their spawning parent pane. */
export function groupSubagentsByParentPaneKey(
  rows: readonly DashboardAgentRow[]
): Map<string, DashboardCardSubagent[]> {
  const byParentPaneKey = new Map<string, DashboardCardSubagent[]>()
  for (const row of rows) {
    if (row.rowSource !== 'subagent') {
      continue
    }
    const parentPaneKey = row.entry.orchestration?.parentPaneKey
    if (!parentPaneKey) {
      continue
    }
    const subagent: DashboardCardSubagent = {
      id: row.paneKey,
      name:
        nonEmpty(row.entry.orchestration?.displayName) ??
        nonEmpty(row.entry.prompt) ??
        row.agentType,
      dotState: dashboardCardDotState(row.state),
      ...(row.childRow?.displayState === 'failed' ? { failed: true as const } : {})
    }
    const existing = byParentPaneKey.get(parentPaneKey)
    if (existing) {
      existing.push(subagent)
    } else {
      byParentPaneKey.set(parentPaneKey, [subagent])
    }
  }
  return byParentPaneKey
}
