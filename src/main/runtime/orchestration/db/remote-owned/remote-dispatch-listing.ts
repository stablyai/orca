import { buildOrchestrationTaskDisplayMetadata } from '../../../../../shared/orchestration/orchestration-task-display'
import { workerResultSummary } from '../../../../../shared/orchestration-session-workers'
import { dispatchWorkerResult } from '../dispatch-context/dispatch-worker-result'
import type { OrchestrationDbConnection } from '../orchestration-db'

/** A paired server's own Dispatch, with the Task fields session workers project without loading raw payloads. */
export type RemoteDispatchListingRow = {
  dispatchId: string
  taskId: string
  runId: string
  environmentId: string
  status: string
  workerState: string | null
  agent: string | null
  progressNote: string | null
  progressUpdatedAt: string | null
  taskSettledHere: number
  createdAt: string
  linkClosed: boolean
  taskCompletedAt: string | null
  updatedAt: string
  worktreeId: string | null
  title: string
  summary: string | null
  pendingQuestion: boolean
}

const REMOTE_DISPATCH_LISTING_BY_IDS_SQL = `SELECT rd.dispatch_id, rd.task_id, rd.run_id, rd.environment_id,
  rd.status, rd.worker_state, rd.last_failure, rd.agent, rd.progress_note, rd.progress_updated_at,
  rd.task_settled_here, rd.created_at, rd.updated_at, rd.worktree_id,
  rd.last_report, link.state AS link_state,
  CASE WHEN p.dispatch_id = rd.dispatch_id THEN t.completed_at END AS task_completed_at,
  t.spec AS task_spec, t.task_title, t.display_name AS task_display_name,
  CASE WHEN p.dispatch_id = rd.dispatch_id AND t.status IN ('completed', 'failed')
    THEN t.result END AS task_result,
  EXISTS (SELECT 1 FROM remote_owned_questions q JOIN messages m ON m.id = q.message_id
    WHERE q.run_id = rd.run_id AND q.dispatch_id = rd.dispatch_id AND q.ended IS NULL) AS pending_question
  FROM remote_dispatches rd
  LEFT JOIN remote_run_links link ON link.conversation_id = rd.conversation_id
  LEFT JOIN tasks t ON t.id = rd.task_id AND t.run_id = rd.run_id
  LEFT JOIN remote_placements p ON p.task_id = rd.task_id AND p.state = 'accepted'
  WHERE rd.dispatch_id IN (SELECT value FROM json_each(?))
    AND (?2 IS NULL OR rd.creator_orca_session_id = ?2)
    AND NOT EXISTS (SELECT 1 FROM dispatch_contexts d WHERE d.id = rd.dispatch_id)
  ORDER BY rd.rowid DESC`

type RawRemoteDispatchListingRow = {
  dispatch_id: string
  task_id: string
  run_id: string
  environment_id: string
  status: string
  worker_state: string | null
  last_failure: string | null
  agent: string | null
  progress_note: string | null
  progress_updated_at: string | null
  task_settled_here: number
  created_at: string
  link_state: string | null
  task_completed_at: string | null
  updated_at: string
  worktree_id: string | null
  last_report: string | null
  task_spec: string | null
  task_title: string | null
  task_display_name: string | null
  task_result: string | null
  pending_question: number
}

export function listRemoteDispatchListingByIds(
  connection: OrchestrationDbConnection,
  dispatchIds: readonly string[],
  creatorSession?: string
): RemoteDispatchListingRow[] {
  if (dispatchIds.length === 0) {
    return []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT aliases every column of RawRemoteDispatchListingRow.
  const rows = connection.db
    .prepare(REMOTE_DISPATCH_LISTING_BY_IDS_SQL)
    .all(JSON.stringify(dispatchIds), creatorSession ?? null) as RawRemoteDispatchListingRow[]
  return rows.map((row) => {
    const display = buildOrchestrationTaskDisplayMetadata({
      spec: row.task_spec ?? '',
      taskTitle: row.task_title,
      displayName: row.task_display_name
    })
    const result = dispatchWorkerResult(row.task_result, row.last_failure) || row.last_report
    return {
      dispatchId: row.dispatch_id,
      taskId: row.task_id,
      runId: row.run_id,
      environmentId: row.environment_id,
      status: row.status,
      workerState: row.worker_state,
      agent: row.agent,
      progressNote: row.progress_note,
      progressUpdatedAt: row.progress_updated_at,
      taskSettledHere: row.task_settled_here,
      createdAt: row.created_at,
      linkClosed: row.link_state === 'closed',
      taskCompletedAt: row.task_completed_at,
      updatedAt: row.updated_at,
      worktreeId: row.worktree_id,
      title: display.taskTitle || display.displayName || row.task_id,
      pendingQuestion: row.pending_question === 1,
      summary: result ? workerResultSummary(result) : null
    }
  })
}
