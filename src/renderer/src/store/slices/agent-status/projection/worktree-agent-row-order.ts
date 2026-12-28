import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'

function comparableNumber(value: number | undefined, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export function comparePaneKeysOrdinal(a: string, b: string): number {
  if (a < b) {
    return -1
  }
  if (a > b) {
    return 1
  }
  return 0
}

/** A Native Chat keeps the place its creation gave it, through resumes and after it closes. */
export function worktreeAgentRowPlacedAt(row: DashboardAgentRow): number {
  return comparableNumber(row.entry.createdAt ?? row.startedAt)
}

export function compareWorktreeAgentRows(a: DashboardAgentRow, b: DashboardAgentRow): number {
  return (
    worktreeAgentRowPlacedAt(a) - worktreeAgentRowPlacedAt(b) ||
    comparableNumber(a.tab.sortOrder) - comparableNumber(b.tab.sortOrder) ||
    comparableNumber(a.tab.createdAt) - comparableNumber(b.tab.createdAt) ||
    comparePaneKeysOrdinal(a.paneKey, b.paneKey)
  )
}
