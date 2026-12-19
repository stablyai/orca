import type { OrchestrationDb } from '../orchestration-db'
import { COORDINATOR_HOST_ID } from '../../../../../shared/orchestration/hosts/host-registry-contract'

const ACTIVE_LOCAL = `status IN ('pending', 'dispatched')`
const ACTIVE_REMOTE = `task_settled_here = 0
  AND (CASE WHEN worker_state IS NULL THEN status IN ('pending', 'dispatched')
       ELSE worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned') END)`

/** One piece of work this coordinator runs on a host, with the keys its recorded needs may use.
 *  unconfirmed: a start sent there that has not answered yet (it may be running). */
export type ActiveHostWork = {
  requestKey: string | null
  dispatchId: string | null
  unconfirmed: boolean
}

// Command jobs still running, on any host (this coordinator's own included).
const JOBS = `SELECT request_key AS request_key, NULL AS dispatch_id, 0 AS unconfirmed FROM host_jobs
  WHERE environment_id = ?1 AND state IN ('starting', 'running')`

// Starts not yet answered, Dispatches the server owns that have not settled (with the request key
// of the placement they were started under), and workers attached the older way. A fenced pod
// dispatch can still await recovery, but it no longer uses resources on the recreated member.
const SERVER_WORK = `${JOBS}
  UNION ALL SELECT request_key, dispatch_id, 1 FROM remote_placements
    WHERE environment_id = ?1 AND state = 'reserved'
  UNION ALL SELECT (SELECT p.request_key FROM remote_placements p
                     WHERE p.dispatch_id = d.dispatch_id LIMIT 1), d.dispatch_id, 0
    FROM remote_dispatches d WHERE d.environment_id = ?1 AND d.${ACTIVE_REMOTE}
      AND NOT EXISTS (SELECT 1 FROM federation_dispatch_leases l
                      WHERE l.dispatch_id = d.dispatch_id AND l.state = 'lost'
                        AND l.reason = 'pool_pod_recreated')
  UNION ALL SELECT NULL, d.id, 0 FROM dispatch_contexts d
    JOIN federated_dispatches f ON f.dispatch_id = d.id
    WHERE f.environment_id = ?1 AND d.${ACTIVE_LOCAL}`

const LOCAL_WORK = `${JOBS}
  UNION ALL SELECT NULL, id, 0 FROM dispatch_contexts
    WHERE ${ACTIVE_LOCAL} AND id NOT IN (SELECT dispatch_id FROM federated_dispatches)`

/**
 * The one definition of "work this coordinator runs on a host now": both the host's load (how
 * many) and its committed needs (which) come from this list, so they cannot disagree. A retained
 * worker that finished is idle.
 */
export function listActiveHostWork(db: OrchestrationDb, environmentId: string): ActiveHostWork[] {
  const sql = environmentId === COORDINATOR_HOST_ID ? LOCAL_WORK : SERVER_WORK
  return db.db
    .prepare(sql)
    .all(environmentId)
    .map((row) => ({
      requestKey: typeof row.request_key === 'string' ? row.request_key : null,
      dispatchId: typeof row.dispatch_id === 'string' ? row.dispatch_id : null,
      unconfirmed: row.unconfirmed === 1
    }))
}

/** Work this coordinator runs on each host now (see listActiveHostWork). */
export function countHostLoads(db: OrchestrationDb, environmentIds: readonly string[]) {
  return new Map(
    environmentIds.map((environmentId) => [
      environmentId,
      listActiveHostWork(db, environmentId).length
    ])
  )
}
