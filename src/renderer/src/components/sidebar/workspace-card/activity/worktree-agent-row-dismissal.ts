import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'

/** Finished rows backed by a status entry; title rows and subagents have nothing to drop. */
export function isDismissibleFinishedAgentRow(row: DashboardAgentRow): boolean {
  return (
    row.rowSource !== 'subagent' &&
    row.runtimePaneId === undefined &&
    (row.state === 'done' || row.state === 'idle')
  )
}

export function finishedAgentRowPaneKeys(rows: readonly DashboardAgentRow[]): string[] {
  return rows.filter(isDismissibleFinishedAgentRow).map((row) => row.paneKey)
}
