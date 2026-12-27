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
import { noteRunQuestionTakers } from '../questions/run-question-takers'
import { withdrawRunAnswersFromOthers } from '../owner-messages/owner-answer-withdrawal'

export type HandOverCoordinatorRunsOptions = {
  /** Put still-open Run-addressed worker asks these takers hold back to unread, so a fresh
   *  replacement Home receives them. */
  reopenQuestionsOf?: readonly string[]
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
      withdrawRunAnswersFromOthers(db, run.id, { paneKey: null, orcaSessionId: to })
      repointUnreadRunMail(db, run.id)
      if (options?.reopenQuestionsOf) {
        db.questions.reopenRunQuestions([run.id], options.reopenQuestionsOf)
      }
      changed.add(mailbox)
    }
    db.db.exec('COMMIT')
  } catch (error) {
    db.db.exec('ROLLBACK')
    throw error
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
