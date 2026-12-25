import {
  decideWorkerTerminalRelease,
  workerKeepOpenReason,
  WORKER_SETTLED_STATES,
  WORKER_TERMINAL_RELEASABLE_ROW_SQL
} from '../../terminal-authority/release/worker-terminal-ownership'
import type {
  WorkerTerminalArchiveKind,
  WorkerTerminalArchiveStatus,
  WorkerTerminalResourceRow
} from '../../terminal-authority/release/worker-terminal-ownership'
import { OrchestrationError } from '../../orchestration-error'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import { parseWorkerTerminalPriorOwnerIds } from '../pane-key-match'
import type { OrchestrationDb } from '../orchestration-db'
import type { WorkerDispatchRow } from '../orchestration-records'
import { isWorkerStopTurnUnproven } from '../worker-dispatch/worker-stop-turn-proof'
import { readWorkerTerminalReleaseAttempt } from './worker-terminal-release-attempt'
import { requestWorkerTerminalRelease } from './worker-terminal-release-request'
import {
  canSettleSweptDeadWorkerTerminal,
  listSettledWorkerTerminalsStillOwned,
  releaseTerminalLessStoppedWorkerInTransaction,
  runInImmediateTransaction,
  type SweptDeadWorkerTerminalRelease
} from './worker-terminal-still-owned-listing'

type DeadWorkerTerminalRelease = {
  requestingDispatchId: string
  resourceId: string
  processIncarnation: string
}

/** Where a proven-exited worker's output lives, read from the row inside the settling transaction. */
type DeadWorkerTerminalOutput = {
  kind: WorkerTerminalArchiveKind
  content: string
  archiveSource: string
  archiveStatus: WorkerTerminalArchiveStatus
}

type ProvenExitedWorkerTerminalRelease = DeadWorkerTerminalRelease & {
  /** The row the caller saw before its awaited proof; any change since voids that proof's intent. */
  expected: Pick<
    WorkerTerminalResourceRow,
    'owner_dispatch_id' | 'host_scope' | 'release_state' | 'retained_reason'
  > & {
    /** The keep-open revision seen with that row; a keep-open since then rewrites the same fields. */
    releaseAttempt?: number
  }
  /** Only an explicit release that proved the worktree removed may settle a user-kept row. */
  allowUserKept?: boolean
  /** The terminal's own exit was observed: records the end of one Orca never owned, and closes nothing. */
  allowExternal?: boolean
  /** Called only when the owner itself settles and has no archive yet. */
  output: (resource: WorkerTerminalResourceRow) => DeadWorkerTerminalOutput
}

/** Settle a resource whose exact process is proven gone, recording where its output lives if nothing has yet. */
export function settleDeadWorkerTerminalRelease(
  this: OrchestrationDb,
  params: ProvenExitedWorkerTerminalRelease
):
  | { disposition: 'released'; resource: WorkerTerminalResourceRow }
  | { disposition: 'already_released'; resource: WorkerTerminalResourceRow }
  | { disposition: 'retained'; resource: WorkerTerminalResourceRow } {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    // Only the call that makes the transition reports it; a concurrent loser sees the winner's row.
    const before = this.getWorkerTerminalResource(params.resourceId)
    if (before?.release_state === 'released') {
      this.db.exec('COMMIT')
      return { disposition: 'already_released', resource: before }
    }
    const resource = releaseDeadWorkerTerminalInTransaction(this, params)
    this.db.exec('COMMIT')
    return resource.release_state === 'released'
      ? { disposition: 'released', resource }
      : { disposition: 'retained', resource }
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

/** Releases a settled worker's own, never-requested terminal (or terminal-less stop) once its process is proven gone. */
export function releaseExitedWorkerTerminalInTransaction(
  database: OrchestrationDb,
  dispatchId: string
): void {
  const resource = database.getWorkerTerminalResourceByOwner(dispatchId)
  if (!resource) {
    releaseTerminalLessStoppedWorkerInTransaction(database, dispatchId)
  } else if (
    resource.release_state === 'not_requested' &&
    resource.process_incarnation &&
    // A chat worker's history stays readable through its unreleased row until a reference is saved.
    (!isStructuredWorkerHandle(resource.terminal_handle) ||
      database.hasWorkerTerminalArchive(dispatchId))
  ) {
    releaseDeadWorkerTerminalInTransaction(database, {
      requestingDispatchId: dispatchId,
      resourceId: resource.id,
      processIncarnation: resource.process_incarnation
    })
  }
}

/** One transaction, so a sweep's page wakes Crew readers once rather than once per row. */
export function settleDeadWorkerTerminalReleases(
  this: OrchestrationDb,
  releases: readonly SweptDeadWorkerTerminalRelease[]
): number {
  return runInImmediateTransaction(
    this,
    () =>
      releases.filter(
        (release) =>
          canSettleSweptDeadWorkerTerminal(
            this,
            this.getWorkerTerminalResource(release.resourceId),
            release
          ) && releaseDeadWorkerTerminalInTransaction(this, release).release_state === 'released'
      ).length
  )
}

/** Marks a resource whose process is proven gone released, inside the caller's transaction. */
export function releaseDeadWorkerTerminalInTransaction(
  database: OrchestrationDb,
  params: DeadWorkerTerminalRelease | ProvenExitedWorkerTerminalRelease
): WorkerTerminalResourceRow {
  const resource = database.getWorkerTerminalResource(params.resourceId)
  if (!resource) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Worker terminal resource ${params.resourceId} was not found.`
    )
  }
  const priorOwners = parseWorkerTerminalPriorOwnerIds(resource.prior_owner_dispatch_ids)
  const requesterRelated =
    resource.owner_dispatch_id === params.requestingDispatchId ||
    priorOwners?.includes(params.requestingDispatchId) === true
  const requester = database.getWorkerDispatch(params.requestingDispatchId)
  const owner = database.getWorkerDispatch(resource.owner_dispatch_id)
  // An unproven stop never settles its worker, yet its exited process needs no terminal.
  const isDone = (worker: WorkerDispatchRow | undefined): boolean =>
    worker !== undefined &&
    (WORKER_SETTLED_STATES.includes(worker.state) || isWorkerStopTurnUnproven(worker))
  const requesterSettled = isDone(requester)
  const ownerSettled = isDone(owner)
  // Exit proves process death, not a recorded output location; require one whenever recording is reachable.
  // Capture runs only while requested; an unrequested or retained owner settles unavailable instead.
  // Identity only: the saved output can be large and is never needed here.
  const archive = database.db
    .prepare('SELECT resource_id FROM worker_terminal_archives WHERE dispatch_id = ?')
    .get(resource.owner_dispatch_id)
  const isOwner = resource.owner_dispatch_id === params.requestingDispatchId
  // A proven-exit settle records output from saved state, whatever the request state; only the owner may.
  const deriveOutput = 'output' in params ? params.output : null
  const recordsOutput = !archive && isOwner && deriveOutput !== null
  const archiveUnreachable =
    recordsOutput ||
    (isOwner &&
      (resource.release_state === 'not_requested' || resource.release_state === 'retained'))
  const expected = 'expected' in params ? params.expected : null
  const clearsUserKeep =
    'allowUserKept' in params &&
    params.allowUserKept === true &&
    workerKeepOpenReason(resource) === 'user_kept'
  const endsExternal =
    'allowExternal' in params &&
    params.allowExternal === true &&
    resource.ownership_state === 'external'
  const unchanged =
    !expected ||
    (resource.owner_dispatch_id === expected.owner_dispatch_id &&
      resource.host_scope === expected.host_scope &&
      resource.release_state === expected.release_state &&
      resource.retained_reason === expected.retained_reason &&
      (expected.releaseAttempt === undefined ||
        readWorkerTerminalReleaseAttempt(database, resource.id) === expected.releaseAttempt))
  if (
    !priorOwners ||
    !requesterRelated ||
    !requesterSettled ||
    !ownerSettled ||
    !unchanged ||
    // A proven-exit settle is the owner's own: a prior owner may not release its successor's row.
    (expected !== null && !isOwner) ||
    resource.process_incarnation !== params.processIncarnation ||
    (archive ? archive.resource_id !== resource.id : !archiveUnreachable) ||
    (decideWorkerTerminalRelease(resource).action !== 'proceed' && !clearsUserKeep && !endsExternal)
  ) {
    return resource
  }
  const output = recordsOutput ? deriveOutput(resource) : null
  if (output) {
    database.storeWorkerTerminalArchive({
      dispatchId: resource.owner_dispatch_id,
      resourceId: resource.id,
      kind: output.kind,
      content: output.content
    })
  }
  database.db
    .prepare(
      `UPDATE worker_terminal_resources
       SET release_state = 'released', ownership_state = 'released', retained_reason = NULL,
           auto_release_at = NULL, archive_source = COALESCE(?, archive_source),
           archive_status = COALESCE(?, archive_status),
           release_requested_at = COALESCE(release_requested_at, datetime('now')),
           release_completed_at = datetime('now'), release_error = NULL,
           updated_at = datetime('now')
       WHERE id = ? AND process_incarnation = ?
         AND (${WORKER_TERMINAL_RELEASABLE_ROW_SQL}
           OR (? = 1 AND ownership_state = 'external' AND release_state <> 'released'))`
    )
    .run(
      output?.archiveSource ?? null,
      output?.archiveStatus ??
        (archive ? null : ('unavailable' satisfies WorkerTerminalArchiveStatus)),
      params.resourceId,
      params.processIncarnation,
      endsExternal ? 1 : 0
    )
  return database.getWorkerTerminalResource(params.resourceId) ?? resource
}

export type WorkerTerminalReleaseMethods = {
  requestWorkerTerminalRelease: typeof requestWorkerTerminalRelease
  settleDeadWorkerTerminalRelease: typeof settleDeadWorkerTerminalRelease
  settleDeadWorkerTerminalReleases: typeof settleDeadWorkerTerminalReleases
  listSettledWorkerTerminalsStillOwned: typeof listSettledWorkerTerminalsStillOwned
}

export function attachWorkerTerminalRelease(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    requestWorkerTerminalRelease,
    settleDeadWorkerTerminalRelease,
    settleDeadWorkerTerminalReleases,
    listSettledWorkerTerminalsStillOwned
  })
}
