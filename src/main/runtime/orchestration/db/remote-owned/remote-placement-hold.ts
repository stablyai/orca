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
  retry?: { retryOf?: string; retriesAttemptHere?: boolean }
): void {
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

/** A start reserved here on a server whose link is still open, with no Dispatch recorded here yet. */
export type RemoteReservedStartRow = {
  task_id: string
  run_id: string
  environment_id: string
  created_at: string
  never_sent_at: string | null
  server_name: string | null
}

/** Newest first, in one Run or every Run. Only open links: under a closed link the server can never
 *  answer, and the placement holds nothing. Two statements, not `? IS NULL OR`, so a named Run reads
 *  through its index. */
export function listReservedRemoteStarts(
  db: OrchestrationDb,
  scope: { runId?: string; limit: number }
): RemoteReservedStartRow[] {
  const select = `SELECT placement.task_id, placement.run_id, placement.environment_id,
      placement.created_at, placement.never_sent_at, link.server_name
    FROM remote_placements placement
    JOIN remote_run_links link
      ON link.conversation_id = placement.conversation_id AND link.state = 'open'
    WHERE placement.state = 'reserved'`
  const order = 'ORDER BY placement.created_at DESC, placement.rowid DESC LIMIT ?'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection names exactly RemoteReservedStartRow's columns.
  return (
    scope.runId === undefined
      ? db.db.prepare(`${select} ${order}`).all(scope.limit)
      : db.db.prepare(`${select} AND placement.run_id = ? ${order}`).all(scope.runId, scope.limit)
  ) as RemoteReservedStartRow[]
}

export function countReservedRemoteStarts(
  db: OrchestrationDb,
  runId: string | undefined
): number {
  const from = `FROM remote_placements placement
    JOIN remote_run_links link
      ON link.conversation_id = placement.conversation_id AND link.state = 'open'
    WHERE placement.state = 'reserved'`
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COUNT(*) returns one number.
  const row = (
    runId === undefined
      ? db.db.prepare(`SELECT COUNT(*) AS count ${from}`).get()
      : db.db.prepare(`SELECT COUNT(*) AS count ${from} AND placement.run_id = ?`).get(runId)
  ) as { count: number }
  return row.count
}

/** A start claimed the Task here: no attempt on a server speaks for it any more. */
export function retireRemotePlacement(db: OrchestrationDb, taskId: string): void {
  db.db.prepare('DELETE FROM remote_placements WHERE task_id = ?').run(taskId)
}

/**
 * Every send under the reservation's key failed before leaving this Orca. It stays reserved, so a
 * same-key retry resends, but a cancel of the Task may now retire it.
 * False when a newer send or a reset owns the reservation.
 */
export function markRemotePlacementNeverSent(
  db: OrchestrationDb,
  taskId: string,
  requestKey: string,
  sendAttempt: number
): boolean {
  const marked = db.db
    .prepare(
      `UPDATE remote_placements SET never_sent_at = datetime('now')
       WHERE task_id = ? AND request_key = ? AND state = 'reserved' AND send_attempt = ?`
    )
    .run(taskId, requestKey, sendAttempt)
  return marked.changes === 1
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
