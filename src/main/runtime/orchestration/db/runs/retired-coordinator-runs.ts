// A coordinator that will never read for its Runs again (a bot Chat replaced by /new or by an agent
// change, a deleted chat, or a terminal that ended with nothing left in its pane) stops coordinating
// them: its Runs are unbound in one write, so their open worker asks are told now and a later ask
// finds no coordinator and is told at once. `run-use` still binds them to a new coordinator.
import type { OrchestrationDb } from '../orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  mailboxAddressOf,
  runCoordinatorKey,
  type OrchestrationCoordinatorKey
} from '../../addressing/orchestration-caller-identity'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { repointUnreadRunMail } from './run-coordinator-handover'
import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'

/** One write that changes who coordinates Runs; the mailboxes it changed are announced after. */
function changeCoordinatorRuns(
  db: OrchestrationDb,
  savepoint: string,
  change: () => string[]
): void {
  const changed = runLifecycleWriteTransaction(db.db, savepoint, change)
  if (changed.length > 0) {
    db.crewChanges.notify(
      Object.assign(new Set(['topology'] as const), { trafficAddresses: new Set(changed) })
    )
  }
}

function retireCoordinatorRuns(
  db: OrchestrationDb,
  coordinator: OrchestrationCoordinatorKey
): void {
  changeCoordinatorRuns(db, 'retire_coordinator_runs', () =>
    db.unbindOtherRunsForCoordinator(coordinator, '')
  )
}

export function retireCoordinatorChatRuns(db: OrchestrationDb, sessionId: string): void {
  if (isOrcaSessionId(sessionId)) {
    retireCoordinatorRuns(db, { orcaSessionId: sessionId, paneKey: null, terminalHandle: null })
  }
}

/** The Runs coordinated from a pane whose terminal ended with no successor in that pane. */
export function retireCoordinatorPaneRuns(db: OrchestrationDb, paneKey: string): void {
  // Read first: most terminals coordinate nothing, and their exit needn't take the write lock.
  if (db.runsBoundToPane(paneKey).length === 0) {
    return
  }
  retireCoordinatorRuns(db, { orcaSessionId: null, paneKey, terminalHandle: null })
}

/** A replaced or deleted chat; the replacement or delete stands even when its Runs can't be retired. */
export function retireChatRuns(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'>,
  sessionId: string | null | undefined
): void {
  if (!sessionId) {
    return
  }
  try {
    retireCoordinatorChatRuns(runtime.getOrchestrationDb(), sessionId)
  } catch (error) {
    console.warn('[orchestration] could not retire a closed chat from its Runs', error)
  }
}

// A Run still has work out: a Task not settled, or a worker a paired server runs not settled there.
const RUN_HAS_WORK_OUT_SQL = `SELECT 1 FROM tasks WHERE run_id = ?1
    AND status IN ('pending', 'ready', 'dispatched', 'blocked')
  UNION ALL
  SELECT 1 FROM remote_dispatches WHERE run_id = ?1 AND status IN ('pending', 'dispatched')
  LIMIT 1`

/**
 * A bot Chat replaced by `/new` or an agent change hands the Runs it coordinates with work still out
 * to the Chat that replaces it, so their workers' reports (a paired server's worker_done too) reach
 * the new Chat instead of a mailbox nobody reads. Settled Runs are retired as before. One write.
 */
export function carryCoordinatorChatRuns(
  db: OrchestrationDb,
  fromSessionId: string,
  toSessionId: string
): string[] {
  if (!isOrcaSessionId(fromSessionId) || !isOrcaSessionId(toSessionId)) {
    return []
  }
  const from: OrchestrationCoordinatorKey = {
    orcaSessionId: fromSessionId,
    paneKey: null,
    terminalHandle: null
  }
  const toAddress = mailboxAddressOf({ orcaSessionId: toSessionId, terminalHandle: null })
  const carried: string[] = []
  changeCoordinatorRuns(db, 'carry_coordinator_runs', () => {
    const addresses: string[] = []
    for (const run of db.runsBoundToCoordinator(from)) {
      if (!db.db.prepare(RUN_HAS_WORK_OUT_SQL).get(run.id)) {
        continue
      }
      const address = mailboxAddressOf(runCoordinatorKey(run))
      // Mail the old Chat never read goes to the Run's mailbox, which the new Chat reads.
      if (address !== null && db.routeAllUnreadDirectMessagesToRunMailbox(run.id, address) > 0) {
        addresses.push(address)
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
        .run(toSessionId, run.id)
      if (toAddress !== null) {
        db.rememberRunCoordinatorHandle(run.id, toAddress)
        addresses.push(toAddress)
      }
      db.fenceUnacknowledgedMailboxDeliveries(`run:${run.id}`)
      // A pointer the old Chat was handed but never read points the new one at nothing.
      repointUnreadRunMail(db, run.id)
      addresses.push(`run:${run.id}`)
      carried.push(run.id)
    }
    // Whatever is left is settled: it stops naming the old Chat, as a retired one does.
    addresses.push(...db.unbindOtherRunsForCoordinator(from, ''))
    return addresses
  })
  // The new coordinator is told of pending escalations and undecided workers, as a bind does.
  for (const runId of carried) {
    db.runCoordinatorBoundListener?.(runId)
  }
  return carried
}

/** A replaced bot Chat's Runs with work out follow its successor; the replacement stands either way. */
export function carryChatRuns(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'>,
  fromSessionId: string,
  toSessionId: string
): void {
  try {
    carryCoordinatorChatRuns(runtime.getOrchestrationDb(), fromSessionId, toSessionId)
  } catch (error) {
    console.warn('[orchestration] could not carry a replaced chat Runs to its successor', error)
    retireChatRuns(runtime, fromSessionId)
  }
}
