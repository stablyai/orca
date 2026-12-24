// Moves one worker (its Tasks, Dispatches, mail and open questions) from the Run that coordinates it
// into another coordinator chat's Run, in one transaction. The worker itself is not touched.
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import type { DispatchContextRow, RunRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { generateId } from '../generated-id'
import { runCoordinatorKey } from '../../addressing/orchestration-caller-identity'
import { resetRunMailboxAudienceCache } from '../messages/run-mailbox-audience-cache'
import { noteQuestionEdge } from '../messages/question-edges'
import { noteRunQuestionTakers } from '../questions/run-question-takers'
import type { OrchestrationDb } from '../orchestration-db'

const UNSETTLED_STATES = new Set(['starting', 'start_unknown', 'stopping', 'stop_unknown'])

export type WorkerTransferPlan = {
  sourceRun: RunRow
  sourceSessionId: OrcaSessionId
  dispatches: DispatchContextRow[]
  taskIds: string[]
}

function refuse(code: string, message: string): never {
  throw new OrchestrationError(code, `${message} Nothing changed.`, { effectsApplied: false })
}

function rowsOfRun(db: OrchestrationDb, runId: string): DispatchContextRow[] {
  return db.db
    .prepare('SELECT id FROM dispatch_contexts WHERE run_id = ? ORDER BY rowid')
    .all(runId)
    .flatMap((row) => db.getDispatchContextById(String(row.id)) ?? [])
}

/** The same worker (retries, follow-ups, reuse of its chat or terminal) and the helpers it started. */
function sameWorkerClosure(
  rows: readonly DispatchContextRow[],
  seeds: readonly string[]
): DispatchContextRow[] {
  const moved = new Set(seeds)
  const related = (a: DispatchContextRow, b: DispatchContextRow): boolean =>
    a.task_id === b.task_id ||
    a.follow_up_of_dispatch_id === b.id ||
    b.follow_up_of_dispatch_id === a.id ||
    a.creator_dispatch_id === b.id ||
    (a.assignee_orca_session_id !== null &&
      a.assignee_orca_session_id === b.assignee_orca_session_id) ||
    (a.assignee_handle !== null && a.assignee_handle === b.assignee_handle)
  let grew = true
  while (grew) {
    grew = false
    const members = rows.filter((row) => moved.has(row.id))
    for (const row of rows) {
      if (!moved.has(row.id) && members.some((member) => related(row, member))) {
        moved.add(row.id)
        grew = true
      }
    }
  }
  return rows.filter((row) => moved.has(row.id))
}

function assertTaskGraphStaysWhole(db: OrchestrationDb, runId: string, taskIds: Set<string>): void {
  const tasks = db.db
    .prepare('SELECT id, parent_id, deps, status FROM tasks WHERE run_id = ?')
    .all(runId)
  for (const task of tasks) {
    if (task.status === 'completed' || task.status === 'failed') {
      continue
    }
    const deps: unknown = JSON.parse(String(task.deps))
    const edges = [...(Array.isArray(deps) ? deps : []), task.parent_id].filter(
      (edge): edge is string => typeof edge === 'string'
    )
    const split = edges.find((edge) => taskIds.has(edge) !== taskIds.has(String(task.id)))
    if (split) {
      refuse(
        'transfer_splits_task_graph',
        `Unfinished Task ${String(task.id)} depends on Task ${split}, and only one of them would move.`
      )
    }
  }
}

/** What a transfer of this Dispatch moves; refuses one that cannot move whole. Reads only. */
export function planWorkerTransfer(
  db: OrchestrationDb,
  dispatchId: string,
  alsoDispatchIds: readonly string[] = []
): WorkerTransferPlan {
  const addressed = db.getDispatchContextById(dispatchId)
  if (!addressed) {
    refuse('dispatch_not_found', `Dispatch ${dispatchId} was not found.`)
  }
  const sourceRun = db.getRunRaw(addressed.run_id)
  const sourceSessionId = sourceRun ? runCoordinatorKey(sourceRun).orcaSessionId : null
  if (!sourceRun || sourceRun.legacy === 1 || !sourceSessionId) {
    refuse('transfer_unsupported', `Run ${addressed.run_id} is not coordinated by a chat.`)
  }
  if (db.getPeerRun(sourceRun.id) || sourceRun.home_database === 'remote') {
    refuse('transfer_unsupported', `Run ${sourceRun.id} is coordinated from another Orca.`)
  }
  const dispatches = sameWorkerClosure(rowsOfRun(db, sourceRun.id), [
    dispatchId,
    ...alsoDispatchIds
  ])
  for (const dispatch of dispatches) {
    if (
      dispatch.contract_version !== ORCHESTRATION_CONTRACT_VERSION ||
      db.getFederatedDispatch(dispatch.id) ||
      db.db.prepare('SELECT 1 FROM remote_placements WHERE dispatch_id = ?').get(dispatch.id)
    ) {
      refuse('transfer_unsupported', `Dispatch ${dispatch.id} runs on another host or an old Orca.`)
    }
    const state = db.getWorkerDispatch(dispatch.id)?.state
    if (state && UNSETTLED_STATES.has(state)) {
      refuse(
        'transfer_worker_unsettled',
        `Dispatch ${dispatch.id} is ${state}; try again once it has started or stopped.`
      )
    }
  }
  const taskIds = [...new Set(dispatches.map((dispatch) => dispatch.task_id))]
  assertTaskGraphStaysWhole(db, sourceRun.id, new Set(taskIds))
  return { sourceRun, sourceSessionId, dispatches, taskIds }
}

function destinationRunId(db: OrchestrationDb, to: OrcaSessionId): string {
  const bound = db.runsBoundToCoordinator({
    orcaSessionId: to,
    paneKey: null,
    terminalHandle: null
  })[0]
  if (bound) {
    return bound.id
  }
  const id = generateId('run')
  db.insertRunRow(id, {
    objective: 'Workers transferred from another chat',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: to
  })
  return id
}

function moveMail(
  db: OrchestrationDb,
  plan: WorkerTransferPlan,
  destination: string
): { pendingQuestionIds: string[] } {
  const ids = JSON.stringify(plan.dispatches.map((dispatch) => dispatch.id))
  const addresses = JSON.stringify(
    plan.dispatches.flatMap((dispatch) => [
      `dispatch:${dispatch.id}`,
      ...(dispatch.assignee_handle ? [dispatch.assignee_handle] : []),
      ...(dispatch.assignee_orca_session_id && isOrcaSessionId(dispatch.assignee_orca_session_id)
        ? [formatOrcaSessionAddress(dispatch.assignee_orca_session_id)]
        : [])
    ])
  )
  const source = plan.sourceRun.id
  const sourceMailbox = `run:${source}`
  const pendingQuestionIds = db.db
    .prepare(
      `SELECT message_id FROM question_threads
       WHERE run_id = ? AND status = 'pending' AND dispatch_id IN (SELECT value FROM json_each(?))`
    )
    .all(source, ids)
    .map((row) => String(row.message_id))
  // Mail the worker sent its coordinator now belongs to the new coordinator's mailbox.
  const movedMail = db.db
    .prepare(
      `UPDATE messages SET to_handle = ?1, run_id = ?2
       WHERE run_id = ?3 AND to_handle = ?4 AND (
         from_handle IN (SELECT value FROM json_each(?5))
         OR id IN (SELECT message_id FROM message_dispatch_provenance
                   WHERE dispatch_id IN (SELECT value FROM json_each(?6)))
         OR CASE WHEN json_valid(payload) THEN json_extract(payload, '$.dispatchId') END
              IN (SELECT value FROM json_each(?6))
         OR id IN (SELECT message_id FROM question_threads
                   WHERE dispatch_id IN (SELECT value FROM json_each(?6))))
       RETURNING id`
    )
    .all(`run:${destination}`, destination, source, sourceMailbox, addresses, ids)
    .map((row) => String(row.id))
  // Mail addressed to the worker itself keeps its address and follows its Dispatch.
  db.db
    .prepare(
      `UPDATE messages SET run_id = ?
       WHERE run_id = ? AND to_handle IN (SELECT value FROM json_each(?))`
    )
    .run(destination, source, addresses)
  // Unanswered questions are shown again even if the old coordinator had read them.
  db.db
    .prepare(`UPDATE messages SET read = 0 WHERE id IN (SELECT value FROM json_each(?))`)
    .run(JSON.stringify(pendingQuestionIds))
  db.db
    .prepare(
      `UPDATE messages SET delivered_at = NULL, pointer_enter_pending = 0,
         pointer_pty_id = NULL, pointer_process_incarnation = NULL
       WHERE to_handle = ? AND read = 0`
    )
    .run(`run:${destination}`)
  db.db
    .prepare(
      `UPDATE question_threads SET run_id = ?
       WHERE run_id = ? AND dispatch_id IN (SELECT value FROM json_each(?))`
    )
    .run(destination, source, ids)
  db.db
    .prepare(
      `UPDATE deliveries SET run_id = ?
       WHERE run_id = ? AND mailbox_handle IN (SELECT value FROM json_each(?))`
    )
    .run(destination, source, addresses)
  // The old coordinator may still acknowledge a batch that lost no mail.
  db.db
    .prepare(
      `UPDATE deliveries SET status = 'fenced'
       WHERE mailbox_handle = ? AND status = 'outstanding' AND EXISTS (
         SELECT 1 FROM json_each(message_ids)
         WHERE value IN (SELECT value FROM json_each(?)))`
    )
    .run(sourceMailbox, JSON.stringify(movedMail))
  noteQuestionEdge({ kind: 'mailbox', mailbox: sourceMailbox })
  return { pendingQuestionIds }
}

export type WorkerTransferResult = {
  sourceRunId: string
  runId: string
  sourceSessionId: OrcaSessionId
  dispatchIds: string[]
  taskIds: string[]
  pendingQuestionIds: string[]
}

export function transferWorker(
  db: OrchestrationDb,
  params: {
    dispatchId: string
    alsoDispatchIds?: readonly string[]
    to: OrcaSessionId
    /** The Run and coordinator the caller admitted; a worker that has left them is refused. */
    from?: { runId: string; sessionId: OrcaSessionId }
  }
): WorkerTransferResult {
  db.db.exec('BEGIN IMMEDIATE')
  let result: WorkerTransferResult
  try {
    // Planned again under the write lock: the preflight read may be stale.
    const plan = planWorkerTransfer(db, params.dispatchId, params.alsoDispatchIds)
    const { from } = params
    if (from && (from.runId !== plan.sourceRun.id || from.sessionId !== plan.sourceSessionId)) {
      refuse('transfer_unsupported', 'The worker changed coordinator during the transfer.')
    }
    // A chat can hold several Runs; one that already coordinates the worker keeps it where it is.
    const destination =
      plan.sourceSessionId === params.to ? plan.sourceRun.id : destinationRunId(db, params.to)
    const moving = {
      sourceRunId: plan.sourceRun.id,
      runId: destination,
      sourceSessionId: plan.sourceSessionId,
      dispatchIds: plan.dispatches.map((dispatch) => dispatch.id),
      taskIds: plan.taskIds
    }
    if (destination === plan.sourceRun.id) {
      db.db.exec('ROLLBACK')
      return { ...moving, pendingQuestionIds: [] }
    }
    const tasks = JSON.stringify(plan.taskIds)
    const ids = JSON.stringify(moving.dispatchIds)
    const { pendingQuestionIds } = moveMail(db, plan, destination)
    for (const table of ['tasks', 'decision_gates']) {
      const column = table === 'tasks' ? 'id' : 'task_id'
      db.db
        .prepare(
          `UPDATE ${table} SET run_id = ?
           WHERE run_id = ? AND ${column} IN (SELECT value FROM json_each(?))`
        )
        .run(destination, plan.sourceRun.id, tasks)
    }
    db.db
      .prepare(
        `UPDATE dispatch_contexts SET run_id = ? WHERE id IN (SELECT value FROM json_each(?))`
      )
      .run(destination, ids)
    // Work the old coordinator started is now the new one's; a helper stays its worker's.
    db.db
      .prepare(
        `UPDATE dispatch_contexts
         SET creator_orca_session_id = ?, creator_handle = NULL, creator_pane_key = NULL,
             creator_turn_source = NULL, creator_answer_delivery_id = NULL
         WHERE id IN (SELECT value FROM json_each(?)) AND creator_dispatch_id IS NULL`
      )
      .run(params.to, ids)
    db.db.exec('COMMIT')
    result = { ...moving, pendingQuestionIds }
  } catch (error) {
    db.db.exec('ROLLBACK')
    throw error
  }
  const mailboxes = [`run:${result.sourceRunId}`, `run:${result.runId}`]
  for (const mailbox of mailboxes) {
    resetRunMailboxAudienceCache(db, mailbox)
  }
  db.workerDockSources.invalidate(result.sourceSessionId)
  db.workerDockSources.invalidate(params.to)
  db.crewChanges.notify(
    Object.assign(new Set(['topology'] as const), { trafficAddresses: new Set(mailboxes) })
  )
  noteRunQuestionTakers(db, result.runId)
  db.runCoordinatorBoundListener?.(result.runId)
  return result
}
