import type { WorkspaceCleanupFailure } from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import type { WorkspaceCleanupRunRow } from './workspace-cleanup-run-store'

function isSameFailure(
  current: WorkspaceCleanupFailure | null,
  next: WorkspaceCleanupFailure
): boolean {
  if (current === next) {
    return true
  }
  if (current === null) {
    return false
  }
  return (
    current.worktreeId === next.worktreeId &&
    current.executionHostId === next.executionHostId &&
    current.displayName === next.displayName &&
    current.message === next.message &&
    Boolean(current.canDeleteAnyway) === Boolean(next.canDeleteAnyway) &&
    Boolean(current.provisional) === Boolean(next.provisional)
  )
}

export function failRow(
  row: WorkspaceCleanupRunRow,
  failure: WorkspaceCleanupFailure
): WorkspaceCleanupRunRow {
  if (row.status === 'deleted') {
    return row
  }
  if (row.status === 'failed' && isSameFailure(row.failure, failure)) {
    return row
  }
  return { ...row, status: 'failed', failure }
}
