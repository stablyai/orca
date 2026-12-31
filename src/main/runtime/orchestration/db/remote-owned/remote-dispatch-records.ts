import type { OrchestrationDb } from '../orchestration-db'
import {
  REMOTE_DISPATCH_COLUMNS,
  REMOTE_DISPATCH_RECORD_COLUMNS,
  REMOTE_OWNED_QUESTION_COLUMNS
} from '../remote-row-column-lists'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import type { RemoteRunLinkRow } from './remote-run-links'
import { SETTLEMENT_ANSWERED, SETTLEMENT_SENT } from './remote-settlement-state'
import { REMOTE_DISPATCH_SETTLED_SQL } from '../questions/question-states-read'
import { currentRunCoordinatorAddressesSql } from '../runs/run-coordinator-orca-session'
import { writtenRow } from './written-row'
import type { RemoteCreatorColumns } from './remote-placement-hold'

export type RemoteDispatchRow = {
  dispatch_id: string
  conversation_id: string
  run_id: string
  environment_id: string
  task_id: string
  status: string
  worker_state: string | null
  last_failure: string | null
  agent: string | null
  last_report: string | null
  dispatched_at: string | null
  completed_at: string | null
  progress_note: string | null
  progress_updated_at: string | null
  stop_owed: number
  stop_count: number
  stop_attempt: number
  stop_retries: number
  stop_retry_at: number | null
  stop_last_error: string | null
  task_settled_here: number
  settlement_state: number
  created_at: string
  updated_at: string
  asker_proven: number
  worktree_id: string | null
} & RemoteCreatorColumns

const SETTLED_WORKER_STATES = ['succeeded', 'failed', 'stopped', 'abandoned']
/** `task_settled_here` for an attempt abandoned here, which a retry may follow at once. */
export const ABANDONED_HERE = 2
const ACTIVE_DISPATCH_STATUSES = ['pending', 'dispatched']

/** Proof the server's worker is done: a settled worker, or a settled context-only Dispatch. */
export function isRemoteDispatchTerminal(
  record: Pick<RemoteDispatchRow, 'status' | 'worker_state'>
): boolean {
  return record.worker_state === null
    ? !ACTIVE_DISPATCH_STATUSES.includes(record.status)
    : SETTLED_WORKER_STATES.includes(record.worker_state)
}

/** A retryable prior: settled there or abandoned here, never circuit_broken. */
export function isRemoteAttemptSettledForRetry(
  record: Pick<RemoteDispatchRow, 'status' | 'worker_state' | 'task_settled_here'>
): boolean {
  return (
    record.status !== 'circuit_broken' &&
    (record.task_settled_here === ABANDONED_HERE ||
      (record.worker_state === null
        ? record.status === 'failed'
        : ['failed', 'stopped', 'abandoned'].includes(record.worker_state)))
  )
}

export function isRemoteDispatchActive(record: Pick<RemoteDispatchRow, 'status'>): boolean {
  return ACTIVE_DISPATCH_STATUSES.includes(record.status)
}

export function getRemoteDispatch(
  db: OrchestrationDb,
  dispatchId: string
): RemoteDispatchRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit column projection matches RemoteDispatchRow.
  return db.db
    .prepare(`SELECT ${REMOTE_DISPATCH_COLUMNS} FROM remote_dispatches WHERE dispatch_id = ?`)
    .get(dispatchId) as RemoteDispatchRow | undefined
}

type RemoteDispatchListRow = RemoteDispatchRow & {
  link_state: RemoteRunLinkRow['state'] | null
  server_name: string | null
}

/** Newest first, in one Run or every Run, with the state of the link each came home under. Two
 *  statements, not `? IS NULL OR`, so a named Run reads through its index. */
export function listRemoteDispatches(
  db: OrchestrationDb,
  scope: { runId?: string; limit: number }
): RemoteDispatchListRow[] {
  const select = `SELECT ${REMOTE_DISPATCH_RECORD_COLUMNS}, link.state AS link_state, link.server_name AS server_name
    FROM remote_dispatches record
    LEFT JOIN remote_run_links link ON link.conversation_id = record.conversation_id`
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the record's columns plus the joined link's state and name.
  return (
    scope.runId === undefined
      ? db.db.prepare(`${select} ORDER BY record.rowid DESC LIMIT ?`).all(scope.limit)
      : db.db
          .prepare(`${select} WHERE record.run_id = ? ORDER BY record.rowid DESC LIMIT ?`)
          .all(scope.runId, scope.limit)
  ) as RemoteDispatchListRow[]
}

export function countRemoteDispatches(db: OrchestrationDb, runId: string | undefined): number {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COUNT(*) returns one number.
  const row = (
    runId === undefined
      ? db.db.prepare('SELECT COUNT(*) AS count FROM remote_dispatches').get()
      : db.db.prepare('SELECT COUNT(*) AS count FROM remote_dispatches WHERE run_id = ?').get(runId)
  ) as { count: number }
  return row.count
}

/** This Orca's own receipt of the start proves its placement's asker asked for the attempt, when
 *  the attempt's record names that asker: only then does its start outcome report where it was
 *  asked. Adoption alone proves no one. */
export function markRemoteAskerProven(
  db: OrchestrationDb,
  dispatchId: string,
  placement: RemoteCreatorColumns
): void {
  db.db
    .prepare(
      `UPDATE remote_dispatches SET asker_proven = 1
       WHERE dispatch_id = ? AND creator_orca_session_id IS ? AND creator_handle IS ?
         AND creator_turn_source IS ?`
    )
    .run(
      dispatchId,
      placement.creator_orca_session_id,
      placement.creator_handle,
      placement.creator_turn_source
    )
}

/** The server's state for the Dispatch, applied in its queue order. A terminal state sends any stop owed at once: its receipt is now the proof. */
export function recordRemoteDispatchState(
  db: OrchestrationDb,
  dispatchId: string,
  state: Pick<RemoteDispatchRow, 'status' | 'worker_state' | 'last_failure' | 'agent'> &
    Partial<Pick<RemoteDispatchRow, 'dispatched_at' | 'completed_at'>>
): RemoteDispatchRow {
  const terminal = isRemoteDispatchTerminal(state)
  db.db
    .prepare(
      `UPDATE remote_dispatches SET
         status = ?, worker_state = ?, last_failure = ?, agent = COALESCE(?, agent),
         stop_retry_at = CASE WHEN ?5 THEN NULL ELSE stop_retry_at END,
         progress_note = CASE WHEN ?5 THEN NULL ELSE progress_note END,
         progress_updated_at = CASE WHEN ?5 THEN NULL ELSE progress_updated_at END,
         dispatched_at = COALESCE(?, dispatched_at),
         completed_at = COALESCE(?, completed_at),
         updated_at = datetime('now')
       WHERE dispatch_id = ?`
    )
    .run(
      state.status,
      state.worker_state,
      state.last_failure,
      state.agent,
      terminal ? 1 : 0,
      state.dispatched_at ?? null,
      state.completed_at ?? null,
      dispatchId
    )
  return writtenRow(getRemoteDispatch(db, dispatchId), `Dispatch ${dispatchId}`)
}

/** Marks the results about to go out and returns their Dispatches, without any whose Task changed
 *  since the batch was read. */
export function markRemoteSettlementsSent(
  db: OrchestrationDb,
  batch: readonly { dispatch_id: string; status: string }[]
): Set<string> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RETURNING names this one column.
  const sent = db.db
    .prepare(
      `UPDATE remote_dispatches SET settlement_state = ${SETTLEMENT_SENT}
       FROM json_each(?) owed
       WHERE remote_dispatches.dispatch_id = json_extract(owed.value, '$.dispatch_id')
         AND settlement_state < ${SETTLEMENT_ANSWERED}
         AND (SELECT status FROM tasks WHERE id = remote_dispatches.task_id)
           = json_extract(owed.value, '$.status')
       RETURNING dispatch_id`
    )
    .all(JSON.stringify(batch.map(({ dispatch_id, status }) => ({ dispatch_id, status })))) as {
    dispatch_id: string
  }[]
  return new Set(sent.map((row) => row.dispatch_id))
}

export function recordRemoteSettlementAnswered(db: OrchestrationDb, dispatchId: string): void {
  db.db
    .prepare(
      `UPDATE remote_dispatches SET settlement_state = ${SETTLEMENT_ANSWERED} WHERE dispatch_id = ?`
    )
    .run(dispatchId)
}

export function recordRemoteDispatchReport(
  db: OrchestrationDb,
  dispatchId: string,
  report: string
): void {
  db.db
    .prepare(`UPDATE remote_dispatches SET last_report = ? WHERE dispatch_id = ?`)
    .run(report, dispatchId)
}

/**
 * One stop intent from this Orca: owed until the server's ordinary stop proves the worker and its
 * helpers stopped, even for a worker already finished, whose helpers may still run. A retry of an
 * intent keeps the count it was first given, so the server replays that stop instead of a new one.
 */
export function oweRemoteDispatchStop(
  db: OrchestrationDb,
  dispatchId: string,
  intentKey: string
): { record: RemoteDispatchRow; stopCount: number } | undefined {
  return runLifecycleWriteTransaction(db.db, 'owe_remote_dispatch_stop', () =>
    oweStopInTransaction(db, dispatchId, intentKey)
  )
}

function oweStopInTransaction(
  db: OrchestrationDb,
  dispatchId: string,
  intentKey: string
): { record: RemoteDispatchRow; stopCount: number } | undefined {
  const record = getRemoteDispatch(db, dispatchId)
  if (!record) {
    return undefined
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT over this table returns exactly these columns.
  const known = db.db
    .prepare('SELECT stop_count FROM remote_stop_intents WHERE dispatch_id = ? AND intent_key = ?')
    .get(dispatchId, intentKey) as { stop_count: number } | undefined
  if (known) {
    return { record, stopCount: known.stop_count }
  }
  db.db
    .prepare(
      `UPDATE remote_dispatches SET
         stop_owed = 1, stop_count = stop_count + 1, stop_attempt = 0,
         stop_retries = 0, stop_retry_at = NULL, stop_last_error = NULL
       WHERE dispatch_id = ?`
    )
    .run(dispatchId)
  db.db
    .prepare(
      'INSERT INTO remote_stop_intents (dispatch_id, intent_key, stop_count) VALUES (?, ?, ?)'
    )
    .run(dispatchId, intentKey, record.stop_count + 1)
  return {
    record: writtenRow(getRemoteDispatch(db, dispatchId), `Dispatch ${dispatchId}`),
    stopCount: record.stop_count + 1
  }
}

/** The key one attempt at the owed stop goes out under; the server runs each distinct key once. */
export function remoteStopKey(
  record: Pick<RemoteDispatchRow, 'dispatch_id' | 'stop_count' | 'stop_attempt'>
): string {
  return `stop-${record.stop_count}.${record.stop_attempt}:${record.dispatch_id}`
}

export function listOwedRemoteStops(
  db: OrchestrationDb,
  environmentId: string,
  now: number
): RemoteDispatchRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit column projection matches RemoteDispatchRow.
  return db.db
    .prepare(
      `SELECT ${REMOTE_DISPATCH_RECORD_COLUMNS} FROM remote_dispatches record
       JOIN remote_run_links link
         ON link.conversation_id = record.conversation_id AND link.state = 'open'
       WHERE record.environment_id = ? AND record.stop_owed = 1
         AND (record.stop_retry_at IS NULL OR record.stop_retry_at <= ?)
       ORDER BY record.rowid`
    )
    .all(environmentId, now) as RemoteDispatchRow[]
}

/** The server no longer has the Dispatch at all; whatever stop was owed for it can never be proven. */
export function abandonRemoteDispatchStop(db: OrchestrationDb, dispatchId: string): void {
  db.db
    .prepare(
      `UPDATE remote_dispatches SET stop_owed = 0, stop_retry_at = NULL WHERE dispatch_id = ?`
    )
    .run(dispatchId)
}

/** Clears the debt only for the count the proof answered; a newer intent since then stays owed. */
export function settleRemoteDispatchStop(
  db: OrchestrationDb,
  dispatchId: string,
  stopCount: number
): boolean {
  return (
    db.db
      .prepare(
        `UPDATE remote_dispatches SET stop_owed = 0, stop_retry_at = NULL, stop_last_error = NULL
         WHERE dispatch_id = ? AND stop_owed = 1 AND stop_count = ?`
      )
      .run(dispatchId, stopCount).changes === 1
  )
}

/** How long a resend waits after its `retries`-th unanswered or unproven try, doubling to a minute. */
export function remoteResendRetryAt(retries: number, now: number): number {
  return now + Math.min(2_000 * 2 ** Math.min(retries, 5), 60_000)
}

/**
 * The server answered without proof. The next attempt waits, then goes out under a new key so the
 * server's ordinary stop really runs again; a send that got no answer keeps its key.
 */
export function deferRemoteDispatchStop(
  db: OrchestrationDb,
  record: Pick<RemoteDispatchRow, 'dispatch_id' | 'stop_count' | 'stop_attempt'>,
  outcome: { answered: boolean; error: string; retryAt: number }
): void {
  db.db
    .prepare(
      `UPDATE remote_dispatches SET
         stop_attempt = CASE WHEN ? THEN stop_attempt + 1 ELSE stop_attempt END,
         stop_retries = stop_retries + 1, stop_retry_at = ?, stop_last_error = ?
       WHERE dispatch_id = ? AND stop_owed = 1 AND stop_count = ? AND stop_attempt = ?`
    )
    .run(
      outcome.answered ? 1 : 0,
      outcome.retryAt,
      outcome.error,
      record.dispatch_id,
      record.stop_count,
      record.stop_attempt
    )
}

export type RemoteOwnedQuestionRow = {
  message_id: string
  conversation_id: string
  run_id: string
  environment_id: string
  dispatch_id: string
  taken_by: string | null
  awaiting: 1 | null
  ended: 'answered' | 'unanswered' | 'dropped' | null
}

/** A question a remote worker asked here, which its server answers. `held`: 1 while its worker still
 *  runs and who held it still coordinates the Run, as COORDINATOR_HOLDS reads a local worker's. */
export function getRemoteOwnedQuestion(
  db: OrchestrationDb,
  messageId: string
): (RemoteOwnedQuestionRow & { held: 0 | 1 }) | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit column projection matches RemoteOwnedQuestionRow, and EXISTS is 0 or 1.
  return db.db
    .prepare(
      `SELECT ${REMOTE_OWNED_QUESTION_COLUMNS}, EXISTS (SELECT 1 FROM runs r
         WHERE r.id = asked.run_id AND asked.held_by IN ${currentRunCoordinatorAddressesSql('r')}
           AND NOT EXISTS (SELECT 1 FROM remote_dispatches rd
             WHERE rd.dispatch_id = asked.dispatch_id AND ${REMOTE_DISPATCH_SETTLED_SQL})) AS held
       FROM remote_owned_questions asked WHERE message_id = ?`
    )
    .get(messageId) as (RemoteOwnedQuestionRow & { held: 0 | 1 }) | undefined
}

const ANSWERED_SQL = `UPDATE remote_owned_questions SET ended = 'answered', awaiting = NULL
  WHERE message_id = ?1`
const HELD_SQL = `UPDATE remote_owned_questions SET held_by = ?3
  WHERE message_id = ?1 AND dispatch_id = ?2 AND EXISTS (SELECT 1 FROM runs r
    WHERE r.id = run_id AND ?3 IN ${currentRunCoordinatorAddressesSql('r')})`

/** Mail about it reached the worker's computer. Its answer: no notice is owed, even after one went.
 *  Other mail (`sent`) holds it, when the Run's current coordinator sent it to the asker. */
export function recordRemoteAskMail(
  db: OrchestrationDb,
  messageId: string,
  sent?: { dispatchId: string | undefined; from: string | undefined }
): void {
  db.db
    .prepare(sent ? HELD_SQL : ANSWERED_SQL)
    .run(...(sent ? [messageId, sent.dispatchId ?? null, sent.from ?? null] : [messageId]))
}
