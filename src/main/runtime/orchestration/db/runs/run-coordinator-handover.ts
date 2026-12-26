// A coordinator that will never read again hands its Runs to the chat that reads its mail now, so their
// workers' later reports and asks reach someone instead of waiting on a closed chat or terminal.
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import type { OrchestrationDb } from '../orchestration-db'
import {
  mailboxAddressOf,
  runCoordinatorKey,
  type OrchestrationCoordinatorKey
} from '../../addressing/orchestration-caller-identity'
import { resetRunMailboxAudienceCache } from '../messages/run-mailbox-audience-cache'
import { noteRunQuestionTakers } from '../questions/run-question-takers'

export type HandOverCoordinatorRunsOptions = {
  /** Put still-open Run-addressed worker asks back to unread so a fresh replacement Home receives them. */
  reopenOpenQuestions?: boolean
}

function reopenOpenRunQuestions(
  db: OrchestrationDb,
  runId: string,
  onlyTakers?: readonly string[]
): boolean {
  if (onlyTakers !== undefined && onlyTakers.length === 0) {
    return false
  }
  const mailbox = `run:${runId}`
  const takerSql = (alias: string) =>
    onlyTakers !== undefined ? ` AND ${alias}.taken_by IN (SELECT value FROM json_each(?3))` : ''
  const params =
    onlyTakers !== undefined ? [runId, mailbox, JSON.stringify(onlyTakers)] : [runId, mailbox]
  const localIds = db.db
    .prepare(
      `SELECT q.message_id FROM question_threads q
       JOIN messages m ON m.id = q.message_id
       WHERE q.run_id = ?1 AND m.to_handle = ?2 AND m.delivery_contract = 'current_delivery'
         AND q.status = 'pending' AND q.told IS NULL
         AND (q.taken_by IS NULL OR q.taken_by NOT LIKE 'dropped:%')${takerSql('q')}
         AND (m.read <> 0 OR q.taken_by IS NOT NULL OR q.awaiting IS NOT NULL)
         AND m.id NOT IN (SELECT message_id FROM structured_mail_sends WHERE mailbox_handle = ?2)`
    )
    .all(...params)
    .flatMap(({ message_id }) => (typeof message_id === 'string' ? [message_id] : []))
  const remoteIds = db.db
    .prepare(
      `SELECT r.message_id FROM remote_owned_questions r
       JOIN messages m ON m.id = r.message_id
       LEFT JOIN remote_dispatches rd ON rd.dispatch_id = r.dispatch_id
       WHERE r.run_id = ?1 AND m.to_handle = ?2 AND m.delivery_contract = 'current_delivery'
         AND r.ended IS NULL
         AND (r.taken_by IS NULL OR r.taken_by NOT LIKE 'dropped:%')${takerSql('r')}
         AND (rd.dispatch_id IS NULL OR (
           COALESCE(rd.worker_state, '') NOT IN ('succeeded', 'failed', 'stopped', 'abandoned')
           AND (rd.worker_state IS NOT NULL OR rd.status IN ('pending', 'dispatched'))
         ))
         AND (m.read <> 0 OR r.taken_by IS NOT NULL OR r.awaiting IS NOT NULL)
         AND m.id NOT IN (SELECT message_id FROM structured_mail_sends WHERE mailbox_handle = ?2)`
    )
    .all(...params)
    .flatMap(({ message_id }) => (typeof message_id === 'string' ? [message_id] : []))
  if (localIds.length === 0 && remoteIds.length === 0) {
    return false
  }
  if (localIds.length > 0) {
    db.db
      .prepare(
        `UPDATE question_threads SET taken_by = NULL, awaiting = NULL
         WHERE message_id IN (SELECT value FROM json_each(?))`
      )
      .run(JSON.stringify(localIds))
  }
  if (remoteIds.length > 0) {
    db.db
      .prepare(
        `UPDATE remote_owned_questions SET taken_by = NULL, awaiting = NULL
         WHERE message_id IN (SELECT value FROM json_each(?))`
      )
      .run(JSON.stringify(remoteIds))
  }
  const allIds = [...new Set([...localIds, ...remoteIds])]
  db.db
    .prepare(
      `UPDATE messages
       SET read = 0, delivered_at = NULL, pointer_enter_pending = 0,
           pointer_pty_id = NULL, pointer_process_incarnation = NULL,
           whole_offer_operation_id = NULL
       WHERE id IN (SELECT value FROM json_each(?))`
    )
    .run(JSON.stringify(allIds))
  return true
}

/** Reopens still-open worker asks on already-moved Runs (e.g. after settling held cards) and resets caches. */
export function reopenMovedRunQuestions(
  db: OrchestrationDb,
  runIds: readonly string[],
  onlyTakers?: readonly string[]
): void {
  if (runIds.length === 0 || (onlyTakers !== undefined && onlyTakers.length === 0)) {
    return
  }
  const reopenedMailboxes: string[] = []
  db.db.exec('BEGIN IMMEDIATE')
  try {
    for (const runId of runIds) {
      if (reopenOpenRunQuestions(db, runId, onlyTakers)) {
        reopenedMailboxes.push(`run:${runId}`)
      }
    }
    db.db.exec('COMMIT')
  } catch (error) {
    db.db.exec('ROLLBACK')
    throw error
  }
  for (const mailbox of reopenedMailboxes) {
    resetRunMailboxAudienceCache(db, mailbox)
  }
}

/** Unread Run mail an earlier coordinator was pointed at is pointed at again, for whoever reads the
 *  Run now. Cards still in a chat move by their own custody. */
export function repointUnreadRunMail(db: OrchestrationDb, runId: string): void {
  db.db
    .prepare(
      `UPDATE messages
       SET delivered_at = NULL, pointer_pty_id = NULL, pointer_process_incarnation = NULL
       WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'
         AND delivered_at IS NOT NULL AND pointer_enter_pending = 0
         AND id NOT IN (SELECT message_id FROM structured_mail_sends WHERE mailbox_handle = ?)`
    )
    .run(`run:${runId}`, `run:${runId}`)
}

/** Every Run `from` coordinates now coordinated from `to`, keeping `to`'s own Runs; true when any moved. */
export function handOverCoordinatorRuns(
  db: OrchestrationDb,
  from: OrchestrationCoordinatorKey,
  to: OrcaSessionId,
  options?: HandOverCoordinatorRunsOptions
): boolean {
  const runs = db.runs.runsBoundToCoordinator(from)
  if (runs.length === 0 || from.orcaSessionId === to) {
    return false
  }
  const changed = new Set<string>([formatOrcaSessionAddress(to)])
  const reopenedMailboxes: string[] = []
  db.db.exec('BEGIN IMMEDIATE')
  try {
    for (const run of runs) {
      const mailbox = `run:${run.id}`
      const address = mailboxAddressOf(runCoordinatorKey(run))
      if (
        address !== null &&
        db.runCoordinatorMail.routeAllUnreadDirectMessagesToRunMailbox(run.id, address) > 0
      ) {
        changed.add(address)
      }
      db.db
        .prepare(
          `UPDATE runs
           SET coordinator_handle = NULL, coordinator_pane_key = NULL, coordinator_orca_session_id = ?,
               coordinator_orca_session_id_generation = consumer_generation + 1,
               consumer_generation = consumer_generation + 1,
               updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(to, run.id)
      db.mailboxDeliveries.fenceUnacknowledgedMailboxDeliveries(mailbox)
      repointUnreadRunMail(db, run.id)
      if (options?.reopenOpenQuestions && reopenOpenRunQuestions(db, run.id)) {
        reopenedMailboxes.push(mailbox)
      }
      changed.add(mailbox)
    }
    db.db.exec('COMMIT')
  } catch (error) {
    db.db.exec('ROLLBACK')
    throw error
  }
  for (const mailbox of reopenedMailboxes) {
    resetRunMailboxAudienceCache(db, mailbox)
  }
  // The Runs' workers other chats started move between these docks' Other chats rows.
  if (from.orcaSessionId !== null) {
    db.workerDockSources.invalidate(from.orcaSessionId)
  }
  db.workerDockSources.invalidate(to)
  db.crewChanges.notify(
    Object.assign(new Set(['topology'] as const), { trafficAddresses: changed })
  )
  for (const run of runs) {
    noteRunQuestionTakers(db, run.id)
    db.runCoordinatorBoundListener?.(run.id)
  }
  return true
}

export function handOverCoordinatorChatRuns(
  db: OrchestrationDb,
  from: OrcaSessionId,
  to: OrcaSessionId,
  options?: HandOverCoordinatorRunsOptions
): boolean {
  return handOverCoordinatorRuns(
    db,
    { orcaSessionId: from, paneKey: null, terminalHandle: null },
    to,
    options
  )
}
