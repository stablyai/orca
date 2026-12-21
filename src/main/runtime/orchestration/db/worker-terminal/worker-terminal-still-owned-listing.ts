import type {
  WorkerTerminalArchiveKind,
  WorkerTerminalArchiveStatus,
  WorkerTerminalReleaseState,
  WorkerTerminalResourceRow
} from '../../terminal-authority/release/worker-terminal-ownership'
import { canReleaseWorkerWithoutOwnedTerminal } from '../../terminal-authority/release/terminal-less-worker-release'
import {
  deriveWorkerOutputReferenceFromSavedState,
  releaseCommitFieldsForCapturedArchive
} from '../../workers/archives/worker-output-archive'
import type { OrchestrationDb } from '../orchestration-db'
import {
  WORKER_TERMINAL_RESOURCE_COLUMN_LIST,
  WORKER_TERMINAL_RESOURCE_COLUMNS,
  selectColumns
} from '../row-column-lists'
import { readWorkerTerminalReleaseAttempt } from './worker-terminal-release-attempt'

const RES_WORKER_TERMINAL_RESOURCE_COLUMNS = selectColumns(WORKER_TERMINAL_RESOURCE_COLUMNS, 'res')

/** Rows a release sweep could ever act on; kept in a partial index so legacy history is never read. */
export const UNRELEASED_MINTED_WORKER_TERMINAL_SQL = `(release_state = 'not_requested'
  OR (release_state = 'retained' AND retained_reason = 'user_requested'))
  AND ownership_state = 'owned'
  AND process_incarnation LIKE '%:________-____-____-____-____________'
  AND terminal_handle NOT LIKE 'structworker\\_%' ESCAPE '\\'`

/** Where a proven-exited worker's output lives, read from the row inside the settling transaction. */
export type DeadWorkerTerminalOutput = {
  kind: WorkerTerminalArchiveKind
  content: string
  archiveSource: string
  archiveStatus: WorkerTerminalArchiveStatus
}

export function deriveDeadTerminalArchiveOutput(
  resource: WorkerTerminalResourceRow
): DeadWorkerTerminalOutput {
  return releaseCommitFieldsForCapturedArchive(
    deriveWorkerOutputReferenceFromSavedState({ resource })
  )
}

export type ReleaseArchiveCommit = Omit<
  Parameters<OrchestrationDb['commitWorkerTerminalArchiveForRelease']>[0],
  'dispatchId' | 'resourceId'
>

/** Re-commits a captured archive if Keep open dropped it before a rejoined release, then settles. */
export function settleWorkerTerminalReleaseWithArchive(
  db: OrchestrationDb,
  resourceId: string,
  dispatchId: string,
  archive: ReleaseArchiveCommit | undefined
): WorkerTerminalResourceRow {
  if (archive && !db.hasWorkerTerminalArchive(dispatchId)) {
    db.commitWorkerTerminalArchiveForRelease({ dispatchId, resourceId, ...archive })
  }
  return db.settleWorkerTerminalRelease(resourceId, dispatchId)
}

export type SweptDeadWorkerTerminalRelease = {
  requestingDispatchId: string
  resourceId: string
  processIncarnation: string
  hostScope: string | null
  expectedReleaseState?: Extract<WorkerTerminalReleaseState, 'not_requested' | 'retained'>
  expectedRetainedReason?: string | null
  expectedAttempt?: number
}

/**
 * One page of minted, sweepable terminal (not chat) worker rows, in owner order. `eligible` marks
 * settled workers before `updatedBefore` (including abandoned/stopped `user_requested` rows, never
 * `user_kept`, `user_owned`, or coordinator-retained succeeded/failed rows).
 */
export function listSettledWorkerTerminalsStillOwned(
  this: OrchestrationDb,
  afterOwnerDispatchId: string,
  limit: number,
  updatedBefore: string
): (WorkerTerminalResourceRow & { eligible: number })[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RES_WORKER_TERMINAL_RESOURCE_COLUMNS names every column of WorkerTerminalResourceRow plus eligible.
  return this.db
    .prepare(
      // Pages on the partial index's own key, so each page reads at most `limit` entries; legacy fences
      // and user-kept/taken-over rows never enter the index.
      `SELECT ${RES_WORKER_TERMINAL_RESOURCE_COLUMNS},
          (
            (
              (res.release_state = 'not_requested' AND w.state IN ('succeeded', 'failed', 'stopped', 'abandoned'))
              OR (res.release_state = 'retained' AND res.retained_reason = 'user_requested' AND w.state IN ('stopped', 'abandoned'))
            )
            AND res.updated_at < ?
          ) AS eligible
        FROM (
          SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST} FROM worker_terminal_resources
            INDEXED BY idx_worker_terminal_resources_sweepable_minted
            WHERE ${UNRELEASED_MINTED_WORKER_TERMINAL_SQL} AND owner_dispatch_id > ?
            ORDER BY owner_dispatch_id LIMIT ?
        ) res
        LEFT JOIN worker_dispatches w ON w.dispatch_id = res.owner_dispatch_id
        ORDER BY res.owner_dispatch_id`
    )
    .all(updatedBefore, afterOwnerDispatchId, limit) as (WorkerTerminalResourceRow & {
    eligible: number
  })[]
}

/** CAS guard for sweep releases: a retain, keep-open, transfer, or release request since staging wins. */
export function canSettleSweptDeadWorkerTerminal(
  database: OrchestrationDb,
  current: WorkerTerminalResourceRow | undefined,
  release: SweptDeadWorkerTerminalRelease
): boolean {
  if (
    !current ||
    current.ownership_state !== 'owned' ||
    current.owner_dispatch_id !== release.requestingDispatchId ||
    current.host_scope !== release.hostScope ||
    current.process_incarnation !== release.processIncarnation
  ) {
    return false
  }
  const expectedState = release.expectedReleaseState ?? 'not_requested'
  if (current.release_state !== expectedState) {
    return false
  }
  if (
    release.expectedAttempt !== undefined &&
    readWorkerTerminalReleaseAttempt(database, release.resourceId) !== release.expectedAttempt
  ) {
    return false
  }
  if (expectedState === 'not_requested') {
    return true
  }
  if (
    current.retained_reason !== 'user_requested' ||
    release.expectedRetainedReason !== 'user_requested'
  ) {
    return false
  }
  const owner = database.getWorkerDispatch(current.owner_dispatch_id)
  return owner?.state === 'stopped' || owner?.state === 'abandoned'
}

/** Runs `fn` inside a `BEGIN IMMEDIATE` transaction, rolling back on throw. */
export function runInImmediateTransaction<T>(database: OrchestrationDb, fn: () => T): T {
  database.db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    database.db.exec('COMMIT')
    return result
  } catch (error) {
    database.db.exec('ROLLBACK')
    throw error
  }
}

/** Marks a terminal-less stopped worker released inside its stop transaction so it never holds a created worktree forever. */
export function releaseTerminalLessStoppedWorkerInTransaction(
  database: OrchestrationDb,
  dispatchId: string
): void {
  if (database.getWorkerTerminalResourceFormerlyOwnedBy(dispatchId)) {
    return
  }
  const dispatch = database.getDispatchContextById(dispatchId)
  const worker = database.getWorkerDispatch(dispatchId)
  if (
    dispatch &&
    worker &&
    worker.stage !== 'released' &&
    canReleaseWorkerWithoutOwnedTerminal(dispatch, worker)
  ) {
    database.db
      .prepare(
        `UPDATE worker_dispatches
         SET stage = 'released', agent_terminal_handle = NULL, updated_at = datetime('now')
         WHERE dispatch_id = ? AND state = ? AND stage <> 'released'`
      )
      .run(dispatchId, worker.state)
  }
}
