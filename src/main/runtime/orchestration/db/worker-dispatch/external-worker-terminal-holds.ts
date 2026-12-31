import {
  SETTLED_DISPATCH_CONTEXT_STATUSES,
  WORKER_SETTLED_STATE_SET,
  type WorkerTerminalResourceRow
} from '../../terminal-authority/release/worker-terminal-ownership'
import type { OrchestrationDbConnection } from '../orchestration-db'

type ExternalWorkerTerminalCandidate = Pick<
  WorkerTerminalResourceRow,
  'id' | 'owner_dispatch_id' | 'ownership_state' | 'release_state' | 'retained_reason'
>

type OwnerStateRow = {
  owner: string
  worker_state: string | null
  remote_state: string | null
  context_status: string | null
}

function isUnreleasableExternalRow(row: ExternalWorkerTerminalCandidate): boolean {
  return (
    row.ownership_state === 'external' &&
    row.release_state === 'not_requested' &&
    row.retained_reason === 'external_terminal'
  )
}

function isOwnerSettled(row: OwnerStateRow): boolean {
  return (
    (row.worker_state !== null || row.remote_state !== null) &&
    (row.worker_state === null || WORKER_SETTLED_STATE_SET.has(row.worker_state)) &&
    (row.remote_state === null || WORKER_SETTLED_STATE_SET.has(row.remote_state)) &&
    (row.context_status === null || SETTLED_DISPATCH_CONTEXT_STATUSES.has(row.context_status))
  )
}

/**
 * IDs of unreleased `external` terminal rows whose owner dispatch is proven settled.
 * Orca never closes an external terminal, so such a row never becomes `released`; once its
 * owner settles it must stop holding cleanup. Unsettled or orphan owners keep the hold.
 */
export function findUnheldExternalWorkerTerminalIds(
  db: OrchestrationDbConnection,
  rows: readonly ExternalWorkerTerminalCandidate[]
): Set<string> {
  const candidates = rows.filter(isUnreleasableExternalRow)
  if (candidates.length === 0) {
    return new Set()
  }
  const ownerIds = [...new Set(candidates.map((row) => row.owner_dispatch_id))]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects exactly these columns.
  const ownerRows = db.db
    .prepare(
      `SELECT target.value AS owner, w.state AS worker_state, r.state AS remote_state,
              d.status AS context_status
         FROM json_each(?) AS target
         LEFT JOIN worker_dispatches AS w ON w.dispatch_id = target.value
         LEFT JOIN remote_dispatch_attachments AS r ON r.dispatch_id = target.value
         LEFT JOIN dispatch_contexts AS d ON d.id = target.value`
    )
    .all(JSON.stringify(ownerIds)) as OwnerStateRow[]
  const settledOwners = new Set(ownerRows.filter(isOwnerSettled).map((row) => row.owner))
  return new Set(
    candidates.filter((row) => settledOwners.has(row.owner_dispatch_id)).map((row) => row.id)
  )
}
