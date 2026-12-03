import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { parseWorkerTerminalHostScope } from '../../../../../shared/orchestration/workers/worker-terminal-host-scope'
import { potentiallyLiveRemoteAttachmentSql } from '../federation/remote-attachment-liveness'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { WORKER_DISPATCH_WORKTREE_EXPR } from './worker-created-worktrees'

export type LiveWorkerLocation = { worktreeId: string; hostId: ExecutionHostId | null }

export type LiveWorkerWorktree =
  | LiveWorkerLocation
  | { worktreeId: null; hostId: ExecutionHostId | null; startParentWorkspaceId: string | null }
  | {
      worktreeId: null
      hostId: ExecutionHostId | null
      assigneeHandle: string | null
      assigneePaneKey: string | null
      assigneeSessionId: string | null
    }

export function readLiveWorkerWorktrees(db: OrchestrationDbConnection): LiveWorkerWorktree[] {
  // Each branch uses an index to visit active rows only.
  const rows = db.db
    .prepare(`
    WITH active AS (
      SELECT dispatch_id, ${WORKER_DISPATCH_WORKTREE_EXPR} AS worktree_id, 0 AS direct, start_options
        FROM worker_dispatches INDEXED BY idx_worker_dispatches_recoverable
       WHERE ${potentiallyLiveRemoteAttachmentSql()}
      UNION ALL
      SELECT dispatch_id, worktree_id, 0 AS direct, NULL
        FROM remote_dispatch_attachments INDEXED BY idx_remote_dispatch_attachments_active_pane
       WHERE ${potentiallyLiveRemoteAttachmentSql()}
      UNION ALL
      SELECT id, NULL, 1 AS direct, NULL
        FROM dispatch_contexts AS assigned INDEXED BY idx_dispatch_status
       WHERE status IN ('pending', 'dispatched')
         AND (assignee_handle IS NOT NULL OR assignee_pane_key IS NOT NULL
              OR assignee_orca_session_id IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM worker_dispatches WHERE dispatch_id = assigned.id)
         AND NOT EXISTS (SELECT 1 FROM remote_dispatch_attachments WHERE dispatch_id = assigned.id)
    )
    SELECT active.worktree_id, active.direct, COALESCE(d.host_scope, t.host_scope) AS host_scope,
           d.assignee_handle, d.assignee_pane_key, d.assignee_orca_session_id, f.environment_id, peer.run_id AS peer_run_id,
           CASE WHEN active.worktree_id IS NULL AND json_valid(active.start_options) THEN json_extract(active.start_options, '$.parentWorkspaceId') END AS parent_workspace_id,
           CASE WHEN active.worktree_id IS NULL AND json_valid(active.start_options) THEN json_extract(active.start_options, '$.parentHostId') END AS parent_host_id,
           CASE WHEN active.worktree_id IS NULL AND json_valid(active.start_options) THEN json_extract(active.start_options, '$.worktree') END AS requested_worktree
      FROM active
      LEFT JOIN dispatch_contexts d ON d.id = active.dispatch_id
      LEFT JOIN worker_terminal_resources t ON t.owner_dispatch_id = active.dispatch_id
      LEFT JOIN federated_dispatches f ON f.dispatch_id = active.dispatch_id
                                     AND active.worktree_id IS NULL AND active.direct = 0
      LEFT JOIN peer_runs peer ON peer.run_id = d.run_id AND active.worktree_id IS NULL AND active.direct = 0
  `)
    .all()
  const matching: LiveWorkerWorktree[] = []
  for (const row of rows) {
    const scope = parseWorkerTerminalHostScope(stringColumn(row.host_scope))
    const hostId = !scope
      ? null
      : scope.kind === 'ssh'
        ? toSshExecutionHostId(scope.targetId)
        : LOCAL_EXECUTION_HOST_ID
    const worktreeId = stringColumn(row.worktree_id)
    if (worktreeId !== null) {
      matching.push({ worktreeId, hostId })
    } else if (row.direct === 1) {
      matching.push({
        worktreeId,
        hostId,
        assigneeHandle: stringColumn(row.assignee_handle),
        assigneePaneKey: stringColumn(row.assignee_pane_key),
        assigneeSessionId: stringColumn(row.assignee_orca_session_id)
      })
    } else if (
      row.peer_run_id == null &&
      !row.environment_id &&
      row.requested_worktree !== 'new-top-level'
    ) {
      matching.push({
        worktreeId,
        startParentWorkspaceId: stringColumn(row.parent_workspace_id),
        hostId: normalizeExecutionHostId(stringColumn(row.parent_host_id)) ?? hostId
      })
    }
  }
  return matching
}

function stringColumn(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}
