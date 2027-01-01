import { buildOrchestrationTaskDisplayMetadata } from '#shared/orchestration/orchestration-task-display'
import {
  workerResultSummary,
  type OrchestrationSessionWorker
} from '#shared/orchestration-session-workers'
import { epoch } from '../utc-timestamp'
import { dispatchWorkerResult } from '../dispatch-context/dispatch-worker-result'
import type { SqliteRow } from '../../../../sqlite/sqlite-statement'
import { remoteWorkerPendingSql } from './remote-worker-dock-candidate'
import { isRemoteDispatchTerminal, type RemoteDispatchRow } from './remote-dispatch-records'

type RemoteSessionRow = Pick<
  RemoteDispatchRow,
  | 'dispatch_id'
  | 'task_id'
  | 'run_id'
  | 'environment_id'
  | 'worktree_id'
  | 'status'
  | 'worker_state'
  | 'agent'
  | 'task_settled_here'
  | 'last_failure'
  | 'last_report'
  | 'progress_note'
  | 'progress_updated_at'
  | 'created_at'
  | 'updated_at'
> & {
  id: string
  position: number
  link_state: string | null
  task_completed_at: string | null
  spec: string | null
  task_title: string | null
  display_name: string | null
  task_result: string | null
  pending_question: number
}

const ELIGIBLE_SESSION_DISPATCH_ROWS = `ranked AS (
    SELECT id, remote, row_number() OVER (ORDER BY created_at DESC, seq DESC, id DESC) - 1 AS position
    FROM eligible WHERE ?3 = 0 OR creator_turn_source = 'connector'
  )
  SELECT ids.id, ids.position, rd.dispatch_id, rd.task_id, rd.run_id, rd.environment_id,
  rd.status, rd.worker_state, rd.last_failure, rd.agent, rd.progress_note, rd.progress_updated_at,
  rd.task_settled_here, rd.created_at, rd.updated_at, rd.worktree_id, rd.last_report,
  link.state AS link_state, t.task_title, t.display_name,
  CASE WHEN COALESCE(trim(t.task_title), '') = '' THEN t.spec END AS spec,
  CASE WHEN p.dispatch_id = rd.dispatch_id THEN t.completed_at END AS task_completed_at,
  CASE WHEN p.dispatch_id = rd.dispatch_id AND t.status IN ('completed', 'failed')
    THEN t.result END AS task_result,
  EXISTS (SELECT 1 FROM remote_owned_questions q JOIN messages m ON m.id = q.message_id
    WHERE q.run_id = rd.run_id AND q.dispatch_id = rd.dispatch_id AND q.ended IS NULL) AS pending_question
  FROM ranked ids
  LEFT JOIN remote_dispatches rd ON ids.remote = 1 AND rd.dispatch_id = ids.id AND rd.creator_orca_session_id = ?1
  LEFT JOIN remote_run_links link ON link.conversation_id = rd.conversation_id
  LEFT JOIN tasks t ON t.id = rd.task_id AND t.run_id = rd.run_id
  LEFT JOIN remote_placements p ON p.task_id = rd.task_id AND p.state = 'accepted'`

// Share the recent limit across hosts, then keep every open attempt. The creator indexes
// supply each side's newest rowids before the merge, even with years of settled work.
export const SESSION_DISPATCHES = `WITH local_recent AS (
    SELECT id, created_at, rowid AS seq, creator_turn_source, 0 AS remote
    FROM dispatch_contexts INDEXED BY idx_dispatch_creator_orca_session_id
    WHERE creator_orca_session_id = ?1 ORDER BY rowid DESC LIMIT ?2
  ), remote_recent AS (
    SELECT dispatch_id AS id, created_at, rowid AS seq, creator_turn_source, 1 AS remote
    FROM remote_dispatches rd INDEXED BY idx_remote_dispatches_creator_session
    WHERE creator_orca_session_id = ?1
      AND NOT EXISTS (SELECT 1 FROM dispatch_contexts d WHERE d.id = rd.dispatch_id)
    ORDER BY rowid DESC LIMIT ?2
  ), recent AS (
    SELECT id, created_at, seq, creator_turn_source, remote FROM local_recent
    UNION ALL SELECT id, created_at, seq, creator_turn_source, remote FROM remote_recent
    ORDER BY created_at DESC, seq DESC, id DESC LIMIT ?2
  ), eligible AS (
    SELECT id, created_at, seq, creator_turn_source, remote FROM recent
    UNION SELECT id, created_at, rowid, creator_turn_source, 0
      FROM dispatch_contexts INDEXED BY idx_dispatch_active_creator_orca_session
      WHERE creator_orca_session_id = ?1 AND status IN ('pending', 'dispatched')
    UNION SELECT dispatch_id, created_at, rowid, creator_turn_source, 1
      FROM remote_dispatches rd INDEXED BY idx_remote_dispatches_active_creator_session
      WHERE creator_orca_session_id = ?1 AND ${remoteWorkerPendingSql('rd')}
  ), ${ELIGIBLE_SESSION_DISPATCH_ROWS}`

const allSessionDispatches = (onlyLocal = '', onlyRemote = ''): string => `WITH eligible AS (
    SELECT id, created_at, rowid AS seq, creator_turn_source, 0 AS remote, task_id, run_id
      FROM dispatch_contexts INDEXED BY idx_dispatch_creator_orca_session_id
      WHERE creator_orca_session_id = ?1 ${onlyLocal}
    UNION ALL SELECT dispatch_id, created_at, rowid, creator_turn_source, 1, task_id, run_id
      FROM remote_dispatches rd INDEXED BY idx_remote_dispatches_creator_session
      WHERE creator_orca_session_id = ?1 ${onlyRemote}
        AND NOT EXISTS (SELECT 1 FROM dispatch_contexts d WHERE d.id = rd.dispatch_id)
  )`

/** What a search matches: the session's Dispatches of any age, newest first, without their reports. */
export const SESSION_DISPATCH_NAMES = `${allSessionDispatches()}
  SELECT e.id, t.task_title, t.display_name,
  CASE WHEN COALESCE(trim(t.task_title), '') = '' THEN t.spec END AS spec
  FROM eligible e LEFT JOIN tasks t ON t.id = e.task_id AND t.run_id = e.run_id
  WHERE ?2 = 0 OR e.creator_turn_source = 'connector'
  ORDER BY e.created_at DESC, e.seq DESC, e.id DESC`

/** The same rows as SESSION_DISPATCHES, for the ids in ?2. */
export const SESSION_DISPATCHES_BY_ID = `${allSessionDispatches(
  'AND id IN (SELECT value FROM json_each(?2))',
  'AND dispatch_id IN (SELECT value FROM json_each(?2))'
)}, ${ELIGIBLE_SESSION_DISPATCH_ROWS}`

export type SessionDispatches = {
  dispatchIds: string[]
  paired?: { order: string[]; workers: OrchestrationSessionWorker[] }
}

/** Rank compact keys first and project each large report on the reader thread. */
export function projectSessionDispatches(rows: Iterable<SqliteRow>): SessionDispatches {
  const dispatchIds: string[] = []
  const order: string[] = []
  const workers: OrchestrationSessionWorker[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SESSION_DISPATCHES joins remote fields only for server-owned ids.
  for (const row of rows as Iterable<
    RemoteSessionRow | { id: string; position: number; dispatch_id: null }
  >) {
    order[row.position] = row.id
    if (row.dispatch_id === null) {
      dispatchIds.push(row.id)
    } else {
      workers[row.position] = projectRemoteSessionWorker(row)
    }
  }
  return {
    dispatchIds,
    paired: workers.length ? { order, workers: workers.filter(Boolean) } : undefined
  }
}

function projectRemoteSessionWorker(row: RemoteSessionRow): OrchestrationSessionWorker {
  const terminal = isRemoteDispatchTerminal(row)
  const closed = row.link_state === 'closed'
  // A local stop request or a server reset supplies no evidence that a process exited.
  const state: OrchestrationSessionWorker['state'] = !terminal
    ? closed
      ? 'failed'
      : 'unverifiable'
    : row.worker_state === 'succeeded' || (row.worker_state === null && row.status === 'completed')
      ? 'completed'
      : row.worker_state === 'stopped'
        ? 'stopped'
        : 'failed'
  const display = buildOrchestrationTaskDisplayMetadata({
    spec: row.spec ?? '',
    taskTitle: row.task_title,
    displayName: row.display_name
  })
  const result = dispatchWorkerResult(row.task_result, row.last_failure) || row.last_report
  const progress =
    row.status === 'dispatched' &&
    !row.task_settled_here &&
    state === 'unverifiable' &&
    row.progress_note
  return {
    dispatchId: row.dispatch_id,
    taskId: row.task_id,
    runId: row.run_id,
    title: display.taskTitle || display.displayName || row.task_id,
    agent: row.agent,
    state,
    activity: 'unknown',
    pendingQuestion: !closed && !terminal && row.pending_question === 1,
    liveness: terminal && row.worker_state !== 'abandoned' ? 'exited' : 'unverifiable',
    host: 'remote',
    hostEnvironmentId: row.environment_id,
    worktreeId: row.worktree_id,
    address: null,
    paneKey: null,
    chatSessionId: null,
    summary: result ? workerResultSummary(result) : null,
    ...(progress
      ? { progressNote: progress, progressUpdatedAt: epoch(row.progress_updated_at) }
      : {}),
    startedAt: epoch(row.created_at) ?? Date.now(),
    settledAt: terminal ? epoch(row.updated_at) : closed ? epoch(row.task_completed_at) : null
  }
}
