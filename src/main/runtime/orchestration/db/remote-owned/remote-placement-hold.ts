import { OrchestrationError } from '../../orchestration-error'
import type { TaskStatus } from '../orchestration-records'
import { everyColumnOf } from '../row-column-lists'
import type { OrchestrationDb } from '../orchestration-db'
import {
  inheritConnectorTurnSource,
  recordedCreatorIdentity,
  type CreatorTurnSourcePredecessor,
  type DispatchCreator,
  type RecordedCreatorIdentity
} from '../dispatch-depth'

export type RemotePlacementRow = {
  task_id: string
  run_id: string
  environment_id: string
  conversation_id: string
  state: 'reserved' | 'accepted'
  request_key: string
  room_operation_id: string | null
  room_request_key: string | null
  bot_work_json: string | null
  prior_task_status: TaskStatus
  dispatch_id: string | null
  created_at: string
  never_sent_at: string | null
  send_attempt: number
  asker_unproven: number
} & RemoteCreatorColumns

/** Who started a server's attempt, as a local Dispatch records its creator. */
export type RemoteCreatorColumns = {
  creator_orca_session_id: string | null
  creator_pane_key: string | null
  creator_handle: string | null
  creator_turn_source: 'connector' | null
}

const REMOTE_PLACEMENT_COLUMNS = everyColumnOf<RemotePlacementRow>()([
  'task_id',
  'run_id',
  'environment_id',
  'conversation_id',
  'state',
  'request_key',
  'room_operation_id',
  'room_request_key',
  'bot_work_json',
  'prior_task_status',
  'dispatch_id',
  'created_at',
  'never_sent_at',
  'send_attempt',
  'creator_orca_session_id',
  'creator_pane_key',
  'creator_handle',
  'creator_turn_source',
  'asker_unproven'
])

export function getRemotePlacement(
  db: OrchestrationDb,
  taskId: string
): RemotePlacementRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: REMOTE_PLACEMENT_COLUMNS names every column of RemotePlacementRow.
  return db.db
    .prepare(`SELECT ${REMOTE_PLACEMENT_COLUMNS} FROM remote_placements WHERE task_id = ?`)
    .get(taskId) as RemotePlacementRow | undefined
}

// Older writers can replace a reservation in place without clearing columns they do not know.
export function placementRoom(placement: RemotePlacementRow): string | null {
  return placement.room_request_key === placement.request_key ? placement.room_operation_id : null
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

/** Narrow projection for retry attribution; never selects `last_report` or other payload columns. */
export function getProvenRemoteDispatchCreator(
  db: OrchestrationDb,
  dispatchId: string,
  runId: string
): CreatorTurnSourcePredecessor | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT names exactly these three creator columns.
  return db.db
    .prepare(
      `SELECT creator_handle, creator_orca_session_id, creator_turn_source
       FROM remote_dispatches
       WHERE dispatch_id = ? AND run_id = ? AND asker_proven = 1`
    )
    .get(dispatchId, runId) as CreatorTurnSourcePredecessor | undefined
}

function getLocalDispatchCreator(
  db: OrchestrationDb,
  dispatchId: string,
  runId: string
): CreatorTurnSourcePredecessor | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT names exactly these three creator columns.
  return db.db
    .prepare(
      `SELECT creator_handle, creator_orca_session_id, creator_turn_source
       FROM dispatch_contexts
       WHERE id = ? AND run_id = ?`
    )
    .get(dispatchId, runId) as CreatorTurnSourcePredecessor | undefined
}

/** Creator identity for a remote placement, inheriting `'connector'` on same-creator retries. */
export function resolveRemotePlacementCreator(
  db: OrchestrationDb,
  runId: string,
  params: {
    creator: DispatchCreator
    retryOf?: string
    retriesAttemptHere?: boolean
  }
): RecordedCreatorIdentity {
  const creator = recordedCreatorIdentity(params.creator)
  if (!params.retryOf || creator.creatorTurnSource !== null) {
    return creator
  }
  const predecessor = params.retriesAttemptHere
    ? getLocalDispatchCreator(db, params.retryOf, runId)
    : getProvenRemoteDispatchCreator(db, params.retryOf, runId)
  return inheritConnectorTurnSource(creator, [predecessor])
}

/** A same-key retry sends again. The server may already hold, or have forgotten, an earlier send
 *  under the key, even one this Orca marked never sent: its next answer proves the recorded asker
 *  only if they ask again. */
export function resendRemoteReservation(
  db: OrchestrationDb,
  existing: RemotePlacementRow,
  creator: DispatchCreator,
  retry: {
    retryOf?: string
    retriesAttemptHere?: boolean
    roomOperationId?: string | null
    botWorkJson?: string | null
  }
): RemotePlacementRow {
  if (existing.never_sent_at === null && placementRoom(existing)) {
    throw new OrchestrationError(
      'operation_unknown',
      'This room start is already in flight. Retry with the same request ID to recover its receipt.'
    )
  }
  const asker = resolveRemotePlacementCreator(db, existing.run_id, {
    creator,
    retryOf: retry?.retryOf,
    retriesAttemptHere: retry?.retriesAttemptHere
  })
  if (
    asker.creatorOrcaSessionId !== existing.creator_orca_session_id ||
    asker.creatorHandle !== existing.creator_handle ||
    asker.creatorTurnSource !== existing.creator_turn_source
  ) {
    db.db
      .prepare('UPDATE remote_placements SET asker_unproven = 1 WHERE task_id = ?')
      .run(existing.task_id)
  }
  // Only a proven unsent attempt may change rooms on the next send.
  const room =
    existing.never_sent_at === null ? placementRoom(existing) : (retry.roomOperationId ?? null)
  db.db
    .prepare(`UPDATE remote_placements SET never_sent_at = CASE WHEN ? IS NULL THEN NULL ELSE never_sent_at END,
      send_attempt = send_attempt + 1, room_operation_id = ?, room_request_key = ?, bot_work_json = ? WHERE task_id = ?`)
    .run(
      room,
      room,
      room ? existing.request_key : null,
      existing.never_sent_at === null ? existing.bot_work_json : (retry.botWorkJson ?? null),
      existing.task_id
    )
  return getRemotePlacement(db, existing.task_id)!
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

// Only the current owner may hand a room launch to the socket. A crash before this point leaves it cancellable.
export function beginRoomSend(
  db: OrchestrationDb,
  taskId: string,
  key: string,
  attempt: number
): void {
  const result = db.db
    .prepare(`UPDATE remote_placements SET never_sent_at = NULL
    WHERE task_id = ? AND request_key = ? AND send_attempt = ? AND state = 'reserved'`)
    .run(taskId, key, attempt)
  if (!result.changes) {
    throw new OrchestrationError(
      'operation_unknown',
      'The room start was superseded or cancelled. Check the original request before retrying.'
    )
  }
}

export function acceptRemotePlacement(
  db: OrchestrationDb,
  placement: RemotePlacementRow,
  dispatchId: string
): void {
  db.db
    .prepare(
      `UPDATE remote_placements SET state = 'accepted', dispatch_id = ?, never_sent_at = NULL WHERE task_id = ?`
    )
    .run(dispatchId, placement.task_id)
  // The relay can be our only answer. Bind the first Dispatch in the same transaction,
  // before its mail is routed. Later attempts must not inherit this room turn.
  const room = placementRoom(placement)
  if (placement.state === 'reserved' && room) {
    db.bindBotGroupWorker(dispatchId, room)
  }
}
