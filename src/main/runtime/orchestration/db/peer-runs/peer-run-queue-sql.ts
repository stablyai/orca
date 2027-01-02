import type Database from '../../../../sqlite/sync-database'
import { REMOTE_OWNED_WIRE_VERSION } from '#shared/orchestration/remote-owned-wire'
import { storedSchemaSql } from '../schema/stored-schema-sql'

/**
 * A Run here whose coordinator is a paired Orca, keyed by the conversation its queue goes home
 * under. It outlives this Orca's resets, so the conversation keeps its Run ID and its sequence.
 * Each conversation's next `to_home` sequence is persistent too, so a reset never reuses one.
 * A worker message's Dispatch is recorded when it is filed, before any reroute into the Run.
 */
export const PEER_RUN_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS peer_runs (
  run_id           TEXT PRIMARY KEY,
  conversation_id  TEXT NOT NULL UNIQUE,
  peer_fingerprint TEXT NOT NULL,
  home_run_id      TEXT NOT NULL,
  home_label       TEXT NOT NULL,
  state            TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open', 'closed')),
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS federation_relay_sequences (
  dispatch_id   TEXT NOT NULL,
  direction     TEXT NOT NULL,
  last_sequence INTEGER NOT NULL,
  PRIMARY KEY (dispatch_id, direction)
);

-- A Dispatch whose report owner's correction is being written: its edges queue nothing until the
-- row is removed, which queues the corrected state once, flagged.
CREATE TABLE IF NOT EXISTS peer_run_corrections (
  dispatch_id TEXT PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS message_dispatch_provenance (
  message_id      TEXT PRIMARY KEY,
  dispatch_id     TEXT NOT NULL,
  task_id         TEXT NOT NULL,
  sender_snapshot TEXT
);
`

const MAX_LAST_FAILURE_CHARS = 16 * 1024

const cappedLastFailure = (value: string) =>
  `CASE WHEN length(${value}) > ${MAX_LAST_FAILURE_CHARS}
    THEN substr(${value}, 1, ${MAX_LAST_FAILURE_CHARS}) || '… (truncated)' ELSE ${value} END`

/** A relay row's payload, with the failure text capped in a `worker_state` an older version queued whole. */
export const RELAY_PAYLOAD_SQL = `CASE
  WHEN kind = 'worker_state' AND length(payload) > ${MAX_LAST_FAILURE_CHARS}
  THEN json_replace(payload, '$.dispatch.lastFailure',
    ${cappedLastFailure("json_extract(payload, '$.dispatch.lastFailure')")})
  ELSE payload END`

/** A peer-Run Dispatch as a `worker_state` item carries it, with its Task and Run. */
const PEER_RUN_DISPATCH_STATE_CREATE_SQL = `CREATE VIEW peer_run_dispatch_state AS
SELECT d.id AS dispatch_id, pr.conversation_id, pr.home_run_id, pr.run_id AS peer_run_id,
  json_object(
    'id', d.id, 'taskId', d.task_id, 'status', d.status, 'workerState', w.state,
    'dispatchedAt', d.dispatched_at, 'completedAt', d.completed_at,
    'lastFailure', ${cappedLastFailure('d.last_failure')}, 'agent', json_extract(w.start_options, '$.agent'),
    'worktreeId', w.worktree_id, 'creatorDispatchId', d.creator_dispatch_id,
    'followUpOf', d.follow_up_of_dispatch_id
  ) AS dispatch_json,
  json_object('status', t.status, 'result', t.result) AS task_json
FROM dispatch_contexts d
JOIN peer_runs pr ON pr.run_id = d.run_id
JOIN tasks t ON t.id = d.task_id
LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id`

const PEER_RUN_DISPATCH_STATE_VIEW_SQL = `
DROP VIEW IF EXISTS peer_run_dispatch_state;
${PEER_RUN_DISPATCH_STATE_CREATE_SQL};
`

const SEQUENCE = `(SELECT last_sequence FROM federation_relay_sequences
  WHERE dispatch_id = conversation_id AND direction = 'to_home')`

const PROGRESS_ID_PREFIX = 'progress_'
export const PEER_RUN_PROGRESS_ID_GLOB = `${PROGRESS_ID_PREFIX}*`

/**
 * Takes the conversation's next sequence, then queues the item under it. `rows` selects at most one
 * row with `conversation_id` and the item's `message_id` and `payload`; both statements read it.
 */
function queueItemStatements(rows: string, kind: string, replace = false): [string, string] {
  return [
    `INSERT INTO federation_relay_sequences (dispatch_id, direction, last_sequence)
     SELECT conversation_id, 'to_home', 1 FROM (${rows}) WHERE true
     ON CONFLICT(dispatch_id, direction) DO UPDATE SET last_sequence = last_sequence + 1`,
    `INSERT INTO federation_relay_items
       (dispatch_id, direction, sequence, message_id, kind, payload, byte_count)
     SELECT conversation_id, 'to_home', ${SEQUENCE}, message_id, '${kind}', payload, length(payload)
     FROM (${rows})${
       replace
         ? ` WHERE true
             ON CONFLICT (dispatch_id, direction, message_id) DO UPDATE SET
               sequence = excluded.sequence, payload = excluded.payload, byte_count = excluded.byte_count,
               acked_at = NULL, created_at = excluded.created_at`
         : ''
     }`
  ]
}

/** One `worker_state` item for a peer-Run Dispatch; its ID is the sequence it is queued under. */
export function peerRunDispatchStateStatements(
  dispatchId: string,
  corrected: boolean,
  removed: string,
  progress = false
): [string, string] {
  // An empty note is a cleared one; every home reads it as none.
  // A newer note replaces the pending snapshot at a new sequence, past any concurrent pull.
  const id = progress ? `'${PROGRESS_ID_PREFIX}' || dispatch_id` : `'state_' || ${SEQUENCE}`
  return queueItemStatements(
    `SELECT conversation_id, ${id} AS message_id,
       json_object(
         'v', ${REMOTE_OWNED_WIRE_VERSION}, 'id', ${id},
         'homeRunId', home_run_id, 'peerRunId', peer_run_id,
         'dispatch', json(dispatch_json), 'task', json(task_json),
         'correctedUnobservedPrompt', json('${corrected}'),
         'removed', ${removed}${
           progress
             ? `, 'progress', json_object('note', coalesce(NEW.progress_note, ''),
                'updatedAt', coalesce(NEW.progress_updated_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))`
             : ''
         }
       ) AS payload
     FROM peer_run_dispatch_state WHERE dispatch_id = ${dispatchId}`,
    'worker_state',
    progress
  )
}

/** A message in a peer Run's mailbox as a `worker_mail` item, with its sender's Dispatch only when that Dispatch is this Run's. */
function peerRunMailItem(row: string): string {
  return `SELECT pr.conversation_id, ${row}.id AS message_id,
       json_object(
         'v', ${REMOTE_OWNED_WIRE_VERSION}, 'id', ${row}.id,
         'homeRunId', pr.home_run_id, 'peerRunId', pr.run_id,
         'message', json_object(
           'from', ${row}.from_handle, 'type', ${row}.type, 'subject', ${row}.subject,
           'body', ${row}.body, 'payload', ${row}.payload, 'priority', ${row}.priority,
           'threadId', ${row}.thread_id, 'replyTo', ${row}.reply_to
         ),
         'dispatchId', p.dispatch_id, 'taskId', p.task_id
       ) AS payload
     FROM peer_runs pr
     LEFT JOIN message_dispatch_provenance p ON p.message_id = ${row}.id
       AND p.dispatch_id IN (SELECT id FROM dispatch_contexts WHERE run_id = pr.run_id)
     WHERE ${row}.to_handle = 'run:' || pr.run_id`
}

/** Mail queues home once, however often it is rerouted into the Run. */
function peerRunMailStatements(row: string): [string, string] {
  return queueItemStatements(
    `${peerRunMailItem(row)}
       AND NOT EXISTS (
         SELECT 1 FROM federation_relay_items
         WHERE dispatch_id = pr.conversation_id AND direction = 'to_home'
           AND message_id = ${row}.id
       )`,
    'worker_mail'
  )
}

/** Mail is stored, then judged: a refusal rewrites the copy still waiting to go home, in its place. */
const REWRITE_QUEUED_PEER_RUN_MAIL = `UPDATE federation_relay_items
  SET (payload, byte_count) =
    (SELECT payload, length(payload) FROM (${peerRunMailItem('NEW')}))
  WHERE direction = 'to_home' AND message_id = NEW.id AND acked_at IS NULL
    AND dispatch_id = (
      SELECT conversation_id FROM peer_runs WHERE run_id = substr(NEW.to_handle, ${'run:'.length + 1})
    )`

const LATEST_TASK_DISPATCH = (taskId: string) =>
  `(SELECT id FROM dispatch_contexts WHERE task_id = ${taskId} ORDER BY rowid DESC LIMIT 1)`

const NOT_CORRECTING = (dispatchId: string) =>
  `NOT EXISTS (SELECT 1 FROM peer_run_corrections WHERE dispatch_id = ${dispatchId})`

const trigger = (statements: string[]) => `BEGIN ${statements.join(';\n')}; END;`

// Flush-left, stored as written, so a changed body differs from sqlite_master and is reinstalled.
const PEER_RUN_QUEUE_TRIGGER_SQL: Record<string, string> = {
  trg_peer_run_mail_insert: `CREATE TRIGGER trg_peer_run_mail_insert AFTER INSERT ON messages
WHEN NEW.to_handle LIKE 'run:%' AND NEW.type <> 'heartbeat'
${trigger(peerRunMailStatements('NEW'))}`,
  trg_peer_run_mail_reroute: `CREATE TRIGGER trg_peer_run_mail_reroute AFTER UPDATE OF to_handle ON messages
WHEN NEW.to_handle LIKE 'run:%' AND NEW.to_handle <> OLD.to_handle AND NEW.type <> 'heartbeat'
${trigger(peerRunMailStatements('NEW'))}`,
  trg_peer_run_mail_rewrite: `CREATE TRIGGER trg_peer_run_mail_rewrite AFTER UPDATE OF subject, body ON messages
WHEN NEW.to_handle LIKE 'run:%' AND NEW.type <> 'heartbeat'
${trigger([REWRITE_QUEUED_PEER_RUN_MAIL])}`,
  trg_peer_run_dispatch_insert: `CREATE TRIGGER trg_peer_run_dispatch_insert AFTER INSERT ON dispatch_contexts
${trigger(peerRunDispatchStateStatements('NEW.id', false, 'NULL'))}`,
  trg_peer_run_dispatch_status: `CREATE TRIGGER trg_peer_run_dispatch_status AFTER UPDATE OF status ON dispatch_contexts
WHEN NEW.status <> OLD.status AND ${NOT_CORRECTING('NEW.id')}
${trigger(peerRunDispatchStateStatements('NEW.id', false, 'NULL'))}`,
  trg_peer_run_dispatch_progress: `CREATE TRIGGER trg_peer_run_dispatch_progress
AFTER UPDATE OF progress_note, progress_updated_at ON dispatch_contexts
WHEN NEW.status = 'dispatched'
  AND (NEW.progress_note IS NOT OLD.progress_note OR NEW.progress_updated_at IS NOT OLD.progress_updated_at)
  AND EXISTS (SELECT 1 FROM peer_runs WHERE run_id = NEW.run_id AND state = 'open')
${trigger(peerRunDispatchStateStatements('NEW.id', false, 'NULL', true))}`,
  trg_peer_run_worker_state: `CREATE TRIGGER trg_peer_run_worker_state AFTER UPDATE OF state ON worker_dispatches
WHEN NEW.state <> OLD.state AND ${NOT_CORRECTING('NEW.dispatch_id')}
${trigger(peerRunDispatchStateStatements('NEW.dispatch_id', false, 'NULL'))}`,
  trg_peer_run_task_status: `CREATE TRIGGER trg_peer_run_task_status AFTER UPDATE OF status ON tasks
WHEN NEW.status <> OLD.status AND NOT EXISTS (
  SELECT 1 FROM peer_run_corrections c CROSS JOIN dispatch_contexts d ON d.id = c.dispatch_id
  WHERE d.task_id = NEW.id
)
${trigger(peerRunDispatchStateStatements(LATEST_TASK_DISPATCH('NEW.id'), false, 'NULL'))}`,
  trg_peer_run_correction: `CREATE TRIGGER trg_peer_run_correction AFTER DELETE ON peer_run_corrections
${trigger(peerRunDispatchStateStatements('OLD.dispatch_id', true, 'NULL'))}`
}

/**
 * Every final message of a peer Run's mailbox and every lifecycle change of its Dispatches, their
 * workers and their Tasks queue home in the transaction that made them. Rebuilt when a body differs.
 * The report owner's unobserved-prompt correction queues once, flagged, after all its writes.
 */
export function createPeerRunQueueTriggers(db: Database.Database): void {
  const expected: Record<string, string> = {
    peer_run_dispatch_state: PEER_RUN_DISPATCH_STATE_CREATE_SQL,
    ...PEER_RUN_QUEUE_TRIGGER_SQL
  }
  const names = Object.keys(expected)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sqlite_master SELECT returns exact name and sql columns.
  const rows = db
    .prepare(
      `SELECT name, sql FROM sqlite_master WHERE type IN ('trigger', 'view') AND name IN (${names
        .map(() => '?')
        .join(',')})`
    )
    .all(...names) as { name: string; sql: string | null }[]
  const stored = new Map(rows.map((row) => [row.name, row.sql]))
  if (
    names.every((name) => storedSchemaSql(stored.get(name)) === storedSchemaSql(expected[name]))
  ) {
    return
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`
      ${PEER_RUN_DISPATCH_STATE_VIEW_SQL}
      ${Object.keys(PEER_RUN_QUEUE_TRIGGER_SQL)
        .map((name) => `DROP TRIGGER IF EXISTS ${name};`)
        .join('\n')}
      ${Object.values(PEER_RUN_QUEUE_TRIGGER_SQL).join(';\n')};
    `)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
