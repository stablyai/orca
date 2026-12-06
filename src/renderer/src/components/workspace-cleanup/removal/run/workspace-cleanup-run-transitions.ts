import type { WorkspaceCleanupCandidate } from '../../../../../../shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import type { WorkspaceCleanupFailure } from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import type {
  WorkspaceCleanupRun,
  WorkspaceCleanupRunAttempts,
  WorkspaceCleanupRunRow,
  WorkspaceCleanupRunRowStatus
} from './workspace-cleanup-run-store'

const UNSETTLED: ReadonlySet<WorkspaceCleanupRunRowStatus> = new Set([
  'waiting',
  'deleting',
  'provisional'
])

export const isTerminalNonFailedRunStatus = (status: WorkspaceCleanupRunRowStatus): boolean =>
  status === 'deleted' || status === 'kept'

/** Running until every row is terminal, so a provisional row keeps the run open. */
export function getWorkspaceCleanupRunPhase(run: WorkspaceCleanupRun): 'running' | 'finished' {
  return run.rows.some((row) => UNSETTLED.has(row.status)) ? 'running' : 'finished'
}

export type WorkspaceCleanupRunCounts = {
  total: number
  deleted: number
  failed: number
  /** Rows no longer waiting or deleting; drives the progress bar. */
  settled: number
}

export function getWorkspaceCleanupRunCounts(run: WorkspaceCleanupRun): WorkspaceCleanupRunCounts {
  let deleted = 0
  let failed = 0
  for (const row of run.rows) {
    // A kept replacement folder still removed the Orca workspace; only its folder stayed on disk.
    if (row.status === 'deleted' || row.status === 'kept') {
      deleted += 1
    } else if (row.status === 'failed') {
      failed += 1
    }
  }
  return { total: run.rows.length, deleted, failed, settled: deleted + failed }
}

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

export function failWorkspaceCleanupRunRow(
  row: WorkspaceCleanupRunRow,
  failure: WorkspaceCleanupFailure
): WorkspaceCleanupRunRow {
  if (isTerminalNonFailedRunStatus(row.status)) {
    return row
  }
  if (row.status === 'failed' && isSameFailure(row.failure, failure)) {
    return row
  }
  return { ...row, status: 'failed', failure }
}

/** Applies `update` to rows the batch owns at its own attempt; anything else is a stale write. */
export function updateOwnedWorkspaceCleanupRunRows(
  state: { run: WorkspaceCleanupRun | null },
  runId: number,
  attempts: WorkspaceCleanupRunAttempts,
  identities: ReadonlySet<string> | null,
  update: (row: WorkspaceCleanupRunRow, identity: string) => WorkspaceCleanupRunRow
): { run: WorkspaceCleanupRun | null } {
  const { run } = state
  if (run === null || run.id !== runId || (identities !== null && identities.size === 0)) {
    return state
  }
  let changed = false
  const rows = run.rows.map((row) => {
    const { identity } = row
    if (
      attempts.get(identity) !== row.attempt ||
      (identities !== null && !identities.has(identity))
    ) {
      return row
    }
    const next = update(row, identity)
    changed ||= next !== row
    return next
  })
  return changed ? { run: { ...run, rows } } : state
}

export function createWorkspaceCleanupRunRow(
  candidate: WorkspaceCleanupCandidate,
  status: WorkspaceCleanupRunRowStatus,
  attempt: number
): WorkspaceCleanupRunRow {
  return {
    identity: getWorkspaceCleanupCandidateIdentity(candidate),
    candidate,
    status,
    failure: null,
    attempt
  }
}
