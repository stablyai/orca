import { tabHasLivePty } from '../../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'

/**
 * Finished rows backed by a status entry; title rows and subagents have nothing to drop. An idle row
 * with a live terminal is still running, so only Done rows are dismissible while a PTY is attached.
 */
export function isDismissibleFinishedAgentRow(
  row: DashboardAgentRow,
  hasLivePty: boolean
): boolean {
  return (
    row.rowSource !== 'subagent' &&
    row.runtimePaneId === undefined &&
    (row.state === 'done' || (row.state === 'idle' && !hasLivePty))
  )
}

export function finishedAgentRowPaneKeys(
  rows: readonly DashboardAgentRow[],
  ptyIdsByTabId: Record<string, string[]>
): string[] {
  return rows
    .filter((row) => isDismissibleFinishedAgentRow(row, tabHasLivePty(ptyIdsByTabId, row.tab.id)))
    .map((row) => row.paneKey)
}
