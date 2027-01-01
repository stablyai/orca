import type { OrchestrationDb } from '../db/orchestration-db'
import { readDispatchPlacement } from '../db/hosts/host-work-needs-store'
import type { WorkerDockPlace } from '#shared/orchestration/dock/worker-dock'
import { isRecord } from '#shared/validation/record'

/** Where placement put this worker and why, for its dock row; absent when nothing placed it. */
export function workerDockPlacement(
  db: OrchestrationDb,
  dispatchId: string
): { host: string; why: string } | undefined {
  const explanation = readDispatchPlacement(db, dispatchId)
  const chosen = isRecord(explanation) && isRecord(explanation.chosen) ? explanation.chosen : null
  return chosen && typeof chosen.name === 'string' && typeof chosen.why === 'string'
    ? { host: chosen.name, why: chosen.why }
    : undefined
}

/** The entry field, present only when placement chose the host. */
export function workerDockPlacementField(
  db: OrchestrationDb,
  dispatchId: string
): { placement?: { host: string; why: string } } {
  const placement = workerDockPlacement(db, dispatchId)
  return placement ? { placement } : {}
}

const wherePoolSql = (
  environmentId: string
) => `(SELECT CASE WHEN json_valid(h.labels) THEN json_extract(h.labels, '$.pool') END
        FROM host_registry h WHERE h.environment_id = ${environmentId}) AS where_pool_name,
      (EXISTS(SELECT 1 FROM host_pool_members m WHERE m.environment_id = ${environmentId})
        OR EXISTS(SELECT 1 FROM host_registry h WHERE h.environment_id = ${environmentId}
          AND h.host_class = 'ephemeral')) AS where_pool`

/** The joined columns workerDockWhereField reads: the remote host a federated dispatch runs on, and
 *  the pool its pod belongs to (declared pools and joinable pools both label members pool=<name>). */
export const WORKER_DOCK_WHERE_SQL = `fd.environment_name AS where_name,
      ${wherePoolSql('fd.environment_id')}`

/** The same columns for a paired server's own worker `rd`, named by its pairing. */
export const remoteDockWhereSql = `(SELECT l.server_name FROM remote_run_links l
        WHERE l.conversation_id = rd.conversation_id) AS where_name,
      ${wherePoolSql('rd.environment_id')}`

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

/** Where a dock row's worker runs: a paired host, a pool's pod, or the chat's own computer. */
export function workerDockWhereField(row: {
  remote?: unknown
  where_name?: unknown
  where_pool?: unknown
  where_pool_name?: unknown
}): { where: WorkerDockPlace } {
  if (row.remote !== 1) {
    return { where: { kind: 'local' } }
  }
  const name = text(row.where_name)
  const pool = text(row.where_pool_name)
  return {
    where: {
      kind: row.where_pool === 1 || pool ? 'pool' : 'host',
      ...(name ? { name } : {}),
      ...(pool ? { pool } : {})
    }
  }
}
