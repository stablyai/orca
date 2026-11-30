import { OrchestrationError } from '../../orchestration-error'
import type { TaskStatus } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { recordedCreatorIdentity, type DispatchCreator } from '../dispatch-depth'
import { getActiveDispatchForTask } from '../dispatch-context/task-dispatch-reconciliation'
import {
  getRemoteDispatch,
  isRemoteDispatchTerminal,
  type RemoteDispatchRow
} from './remote-dispatch-records'

export type RemotePlacementRow = {
  task_id: string
  run_id: string
  environment_id: string
  conversation_id: string
  state: 'reserved' | 'accepted'
  request_key: string
  prior_task_status: TaskStatus
  dispatch_id: string | null
  created_at: string
  never_sent_at: string | null
  send_attempt: number
  asker_unproven: number
  bot_id: string | null
} & RemoteCreatorColumns

/** Who started a server's attempt, as a local Dispatch records its creator. */
export type RemoteCreatorColumns = {
  creator_orca_session_id: string | null
  creator_pane_key: string | null
  creator_handle: string | null
  creator_turn_source: 'connector' | null
}

export function getRemotePlacement(
  db: OrchestrationDb,
  taskId: string
): RemotePlacementRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns exactly its row shape.
  return db.db.prepare('SELECT * FROM remote_placements WHERE task_id = ?').get(taskId) as
    | RemotePlacementRow
    | undefined
}

export function noteRemoteRunLinkPeerRun(
  db: OrchestrationDb,
  conversationId: string,
  peerRunId: string
): void {
  db.db
    .prepare(
      `UPDATE remote_run_links SET peer_run_id = ? WHERE conversation_id = ? AND peer_run_id IS NULL`
    )
    .run(peerRunId, conversationId)
}

/** A same-key retry sends again. The server may already hold, or have forgotten, an earlier send
 *  under the key, even one this Orca marked never sent: its next answer proves the recorded asker
 *  only if they ask again. */
export function resendRemoteReservation(
  db: OrchestrationDb,
  existing: RemotePlacementRow,
  creator: DispatchCreator
): void {
  const asker = recordedCreatorIdentity(creator)
  if (
    asker.creatorOrcaSessionId !== existing.creator_orca_session_id ||
    asker.creatorHandle !== existing.creator_handle ||
    asker.creatorTurnSource !== existing.creator_turn_source
  ) {
    db.db
      .prepare('UPDATE remote_placements SET asker_unproven = 1 WHERE task_id = ?')
      .run(existing.task_id)
  }
  db.db
    .prepare('UPDATE remote_placements SET never_sent_at = NULL WHERE task_id = ?')
    .run(existing.task_id)
}

/**
 * The Task's placement on a server, while its link is open. Under a closed link (a re-made
 * pairing) the server can never answer for it, so it holds nothing: not the Task, not its starts.
 */
export function getLiveRemotePlacement(
  db: OrchestrationDb,
  taskId: string
): RemotePlacementRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT placement.* over this table returns exactly its row shape.
  return db.db
    .prepare(
      `SELECT placement.* FROM remote_placements placement
       JOIN remote_run_links link
         ON link.conversation_id = placement.conversation_id AND link.state = 'open'
       WHERE placement.task_id = ?`
    )
    .get(taskId) as RemotePlacementRow | undefined
}

/** A start claimed the Task here: no attempt on a server speaks for it any more. */
export function retireRemotePlacement(db: OrchestrationDb, taskId: string): void {
  db.db.prepare('DELETE FROM remote_placements WHERE task_id = ?').run(taskId)
}

/**
 * Every send under the reservation's key failed before leaving this Orca. It stays reserved, so a
 * same-key retry resends, but a cancel of the Task may now retire it.
 */
export function markRemotePlacementNeverSent(
  db: OrchestrationDb,
  taskId: string,
  requestKey: string,
  sendAttempt: number
): void {
  db.db
    .prepare(
      `UPDATE remote_placements SET never_sent_at = datetime('now')
       WHERE task_id = ? AND request_key = ? AND state = 'reserved' AND send_attempt = ?`
    )
    .run(taskId, requestKey, sendAttempt)
}

/**
 * A cancel of the Task retires its reservation when no start for it can have reached the server:
 * no attempt there, and every send failed before leaving this Orca. Any other reservation may
 * stand for a Dispatch the server created, so it keeps holding the Task.
 */
export function retireNeverSentReservation(db: OrchestrationDb, taskId: string): void {
  db.db
    .prepare(
      `DELETE FROM remote_placements
       WHERE task_id = ? AND state = 'reserved' AND dispatch_id IS NULL
         AND never_sent_at IS NOT NULL
         AND conversation_id IN (SELECT conversation_id FROM remote_run_links WHERE state = 'open')`
    )
    .run(taskId)
}

/**
 * A Task placed on this server through a link its re-made or removed pairing closed is still held
 * there under that link's Run, which this pairing cannot reach; the Task is not reused there.
 */
export function refuseTaskOfClosedPairing(
  db: OrchestrationDb,
  taskId: string,
  server: { peerFingerprint: string; name: string }
): void {
  const earlier = db.db
    .prepare(
      `SELECT 1 FROM remote_placements placement
       JOIN remote_run_links earlier ON earlier.conversation_id = placement.conversation_id
       WHERE placement.task_id = ? AND earlier.state = 'closed' AND earlier.peer_fingerprint = ?`
    )
    .get(taskId, server.peerFingerprint)
  if (earlier) {
    throw new OrchestrationError(
      'task_not_startable',
      `Task ${taskId} was placed through a pairing with ${server.name} that was re-made or removed; create a new task to run it there. No effects were applied.`,
      { taskId, effectsApplied: false }
    )
  }
}

/**
 * The attempt whose result the Task takes: the Dispatch its placement holds, unless the Task has
 * since been started here, where a local Dispatch speaks for it.
 */
export function currentRemoteAttempt(
  db: OrchestrationDb,
  taskId: string
): RemoteDispatchRow | undefined {
  const placement = getLiveRemotePlacement(db, taskId)
  if (
    placement?.state !== 'accepted' ||
    !placement.dispatch_id ||
    getActiveDispatchForTask(db, taskId)
  ) {
    return undefined
  }
  return getRemoteDispatch(db, placement.dispatch_id)
}

/**
 * How a Task's placement on a server holds it, for the guards a local Dispatch would trip: a
 * reservation holds it as a starting worker; an accepted attempt as its Dispatch and worker do.
 */
export function remoteHoldOnTask(
  db: OrchestrationDb,
  taskId: string
): { dispatchId: string | null; active: boolean; liveWorker: boolean } | undefined {
  const placement = getLiveRemotePlacement(db, taskId)
  if (!placement) {
    return undefined
  }
  if (placement.state === 'reserved') {
    return { dispatchId: placement.dispatch_id, active: true, liveWorker: true }
  }
  const attempt = currentRemoteAttempt(db, taskId)
  if (!attempt || attempt.task_settled_here) {
    return undefined
  }
  // The server owns the Task until its result has come home: a finished worker whose Task here is
  // still dispatched holds it just as a running one does.
  const held = !isRemoteDispatchTerminal(attempt) || db.getTask(taskId)?.status === 'dispatched'
  return held ? { dispatchId: attempt.dispatch_id, active: true, liveWorker: true } : undefined
}
