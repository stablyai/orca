import type { OrchestrationDb } from '../orchestration-db'
import type { LeasedDispatchFacts } from './federation-lease-store'

type FactsRow = {
  dispatch_id: string
  environment_id: string
  environment_name: string | null
  run_id: string | null
  task_id: string | null
  conversation_id: string | null
  worktree_id: string | null
  agent: string | null
  peer_fingerprint: string | null
  created_at: string | null
}

const FEDERATED_SELECT = `
  SELECT fd.dispatch_id, fd.environment_id, fd.environment_name, dc.run_id, dc.task_id,
         NULL AS conversation_id, fd.remote_worktree_id AS worktree_id, NULL AS agent,
         fd.peer_fingerprint, dc.created_at
    FROM federated_dispatches fd
    INNER JOIN dispatch_contexts dc ON dc.id = fd.dispatch_id
    INNER JOIN worker_dispatches wd ON wd.dispatch_id = fd.dispatch_id`

const REMOTE_OWNED_SELECT = `
  SELECT rd.dispatch_id, rd.environment_id, link.server_name AS environment_name, rd.run_id, rd.task_id,
         rd.conversation_id, rd.worktree_id, rd.agent, link.peer_fingerprint, rd.created_at
    FROM remote_dispatches rd
    LEFT JOIN remote_run_links link ON link.conversation_id = rd.conversation_id`

// A remote-owned worker is potentially running until its server reports it settled.
const REMOTE_OWNED_ACTIVE = `rd.status IN ('pending', 'dispatched')
  AND (rd.worker_state IS NULL OR rd.worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned'))`

const FEDERATED_ACTIVE = `wd.state IN ('starting', 'ready', 'stopping', 'start_unknown', 'stop_unknown')`

function toFacts(kind: LeasedDispatchFacts['kind']) {
  return (row: FactsRow): LeasedDispatchFacts => ({
    dispatchId: row.dispatch_id,
    environmentId: row.environment_id,
    environmentName: row.environment_name,
    kind,
    runId: row.run_id,
    taskId: row.task_id,
    conversationId: row.conversation_id,
    worktreeId: row.worktree_id,
    agent: row.agent,
    peerFingerprint: row.peer_fingerprint,
    createdAt: row.created_at
  })
}

/** Work on paired servers that may still be running: what the lease monitor watches. */
export function listActiveLeasedDispatches(db: OrchestrationDb): LeasedDispatchFacts[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both selects name exactly FactsRow's columns.
  const federated = db.db
    .prepare(`${FEDERATED_SELECT} WHERE ${FEDERATED_ACTIVE} ORDER BY fd.rowid`)
    .all() as FactsRow[]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both selects name exactly FactsRow's columns.
  const remoteOwned = db.db
    .prepare(`${REMOTE_OWNED_SELECT} WHERE ${REMOTE_OWNED_ACTIVE} ORDER BY rd.rowid`)
    .all() as FactsRow[]
  return [...federated.map(toFacts('federated')), ...remoteOwned.map(toFacts('remote_owned'))]
}

/** The same facts for any dispatch, active or not, so a settled lost lease still lists with its ids. */
export function readLeasedDispatchFacts(
  db: OrchestrationDb,
  dispatchId: string
): LeasedDispatchFacts | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both selects name exactly FactsRow's columns.
  const federated = db.db
    .prepare(`${FEDERATED_SELECT} WHERE fd.dispatch_id = ?`)
    .get(dispatchId) as FactsRow | undefined
  if (federated) {
    return toFacts('federated')(federated)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both selects name exactly FactsRow's columns.
  const remoteOwned = db.db
    .prepare(`${REMOTE_OWNED_SELECT} WHERE rd.dispatch_id = ?`)
    .get(dispatchId) as FactsRow | undefined
  return remoteOwned ? toFacts('remote_owned')(remoteOwned) : null
}

/** Its Task's newest attempt, unfinished, and not settled here except by a resume of it that failed. */
export function remoteWorkUnfinishedHere(db: OrchestrationDb, dispatchId: string): boolean {
  return (
    db.db
      .prepare(
        `SELECT 1 FROM remote_dispatches rd
          WHERE rd.dispatch_id = ? AND rd.status <> 'completed'
            AND (rd.worker_state IS NULL OR rd.worker_state <> 'succeeded')
            AND (rd.task_settled_here = 0 OR EXISTS (
              SELECT 1 FROM task_move_generations move
               WHERE move.task_id = rd.task_id AND move.state = 'failed'
                 AND move.current_dispatch_id = rd.dispatch_id))
            AND NOT EXISTS (
              SELECT 1 FROM remote_dispatches later
               WHERE later.task_id = rd.task_id AND later.rowid > rd.rowid)
            AND NOT EXISTS (
              SELECT 1 FROM dispatch_contexts dc
               WHERE dc.task_id = rd.task_id AND dc.id <> rd.dispatch_id
                 AND dc.created_at > rd.created_at)`
      )
      .get(dispatchId) !== undefined
  )
}
