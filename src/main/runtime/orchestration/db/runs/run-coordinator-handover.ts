// A coordinator that will never read again hands its Runs to the chat that reads its mail now, so their
// workers' later reports and asks reach someone instead of waiting on a closed chat or terminal.
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import type { OrchestrationDb } from '../orchestration-db'
import type { RunRow } from '../orchestration-records'
import {
  mailboxAddressOf,
  runBoundToCoordinator,
  runCoordinatorKey,
  type OrchestrationCoordinatorKey
} from '../../addressing/orchestration-caller-identity'
import {
  joinSharedRun,
  leaveSharedRun,
  routeSharedMemberDirectMail,
  sharedRunBindings
} from './shared-run-coordinators'
import { noteRunQuestionTakers } from '../questions/run-question-takers'

export type HandOverCoordinatorRunsOptions = {
  /** Put still-open Run-addressed worker asks these takers hold back to unread, so a fresh
   *  replacement Home receives them. */
  reopenQuestionsOf?: readonly string[]
  /** The ended terminal `from` was shown in. */
  departedPtyId?: string | null
}

/** Unread Run mail an earlier coordinator was pointed at is pointed at again, for whoever reads the
 *  Run now. Cards still in a chat move by their own custody, and `departedPtyId` leaves pointers other
 *  terminals hold. */
export function repointUnreadRunMail(
  db: OrchestrationDb,
  runId: string,
  departedPtyId?: string
): void {
  db.db
    .prepare(
      `UPDATE messages
       SET delivered_at = NULL, pointer_pty_id = NULL, pointer_process_incarnation = NULL
       WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'
         AND delivered_at IS NOT NULL AND pointer_enter_pending = 0
         AND (? IS NULL OR pointer_pty_id IS NULL OR pointer_pty_id = ?)
         AND id NOT IN (SELECT message_id FROM structured_mail_sends WHERE mailbox_handle = ?)`
    )
    .run(`run:${runId}`, departedPtyId ?? null, departedPtyId ?? null, `run:${runId}`)
}

/** Moves one member's place in a shared Run; the other members and the shared inbox stay as they are. */
function handOverSharedRunMembership(
  db: OrchestrationDb,
  run: RunRow,
  from: OrchestrationCoordinatorKey,
  to: OrcaSessionId,
  departedPtyId: string | null | undefined
): void {
  const inTerminal = sharedRunBindings(db, from).some(
    (binding) => binding.run_id === run.id && binding.pane_key !== null
  )
  routeSharedMemberDirectMail(db, run.id, from)
  leaveSharedRun(db, run.id, from)
  const destination = { terminalHandle: null, paneKey: null, orcaSessionId: to }
  if (sharedRunBindings(db, destination).some((binding) => binding.run_id === run.id)) {
    db.runCoordinatorMail.routeAllUnreadDirectMessagesToRunMailbox(
      run.id,
      formatOrcaSessionAddress(to)
    )
  } else {
    joinSharedRun(db, run.id, destination)
  }
  if (runBoundToCoordinator(run, from)) {
    db.db
      .prepare(
        `UPDATE runs
         SET coordinator_handle = NULL, coordinator_pane_key = NULL, coordinator_orca_session_id = ?,
             coordinator_orca_session_id_generation = consumer_generation,
             updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(to, run.id)
  }
  // An unknown terminal repoints every pointer: a second pointer costs less than a lost report.
  repointUnreadRunMail(db, run.id, departedPtyId ?? (inTerminal ? undefined : ''))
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
      if (run.shared) {
        handOverSharedRunMembership(db, run, from, to, options?.departedPtyId)
        changed.add(mailbox)
        continue
      }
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
