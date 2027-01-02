import { scopedCrewChange } from '../../crew/crew-changes'
import { notifyCrewIfReleaseMoved } from '../../crew/crew-mutation-notifications'
import { OrchestrationStore } from '../orchestration-store'
import {
  decideWorkerTerminalRelease,
  isWorkerTerminalAsSeen,
  workerKeepOpenReason,
  WORKER_SETTLED_STATES,
  WORKER_TERMINAL_RELEASABLE_ROW_SQL
} from '../../terminal-authority/release/worker-terminal-ownership'
import type {
  SeenWorkerTerminal,
  WorkerTerminalArchiveKind,
  WorkerTerminalArchiveStatus,
  WorkerTerminalResourceRow,
  WorkerTerminalRetainedReason
} from '../../terminal-authority/release/worker-terminal-ownership'
import { OrchestrationError } from '../../orchestration-error'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { parseWorkerTerminalPriorOwnerIds } from '../pane-key-match'
import type { OrchestrationDb } from '../orchestration-db'
import { readWorkerTerminalReleaseAttempt } from './worker-terminal-release-attempt'
import {
  requestWorkerTerminalRelease,
  type WorkerTerminalReleaseOptions
} from './worker-terminal-release-request'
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
  expected: SeenWorkerTerminal & {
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

/** Releases a settled worker's own, never-requested terminal (or terminal-less stop) once its process is proven gone. */
export function releaseExitedWorkerTerminalInTransaction(
  database: OrchestrationDb,
  dispatchId: string
): void {
  const resource = database.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
  if (!resource) {
    releaseTerminalLessStoppedWorkerInTransaction(database, dispatchId)
  } else if (
    resource.release_state === 'not_requested' &&
    resource.process_incarnation &&
    // A chat worker's history stays readable through its unreleased row until a reference is saved.
    (!isStructuredWorkerHandle(resource.terminal_handle) ||
      database.terminalArchives.hasWorkerTerminalArchive(dispatchId))
  ) {
    releaseDeadWorkerTerminalInTransaction(database, {
      requestingDispatchId: dispatchId,
      resourceId: resource.id,
      processIncarnation: resource.process_incarnation
    })
  }
}

function isWorkerSettled(database: OrchestrationDb, dispatchId: string): boolean {
  const worker = database.workerDispatches.getWorkerDispatch(dispatchId)
  return Boolean(worker && WORKER_SETTLED_STATES.includes(worker.state))
}

/** A proven-exit settle is the owner's own: a prior owner may not release its successor's row. */
function mayAskForRelease(
  priorOwners: readonly string[] | null,
  requestingDispatchId: string,
  { isOwner, isProvenExit }: { isOwner: boolean; isProvenExit: boolean }
): boolean {
  return (
    priorOwners !== null &&
    (isOwner || (!isProvenExit && priorOwners.includes(requestingDispatchId)))
  )
}

/** Exit proves process death, not a recorded output location; require one whenever recording is reachable.
 *  Capture runs only while requested; an unrequested or retained owner settles unavailable instead. */
function isOutputAccountedFor(
  resource: WorkerTerminalResourceRow,
  archivedResourceId: unknown,
  { isOwner, recordsOutput }: { isOwner: boolean; recordsOutput: boolean }
): boolean {
  if (archivedResourceId !== undefined) {
    return archivedResourceId === resource.id
  }
  return (
    recordsOutput ||
    (isOwner &&
      (resource.release_state === 'not_requested' || resource.release_state === 'retained'))
  )
}

function clearsUserKeep(
  resource: WorkerTerminalResourceRow,
  params: DeadWorkerTerminalRelease | ProvenExitedWorkerTerminalRelease
): boolean {
  return (
    'allowUserKept' in params &&
    params.allowUserKept === true &&
    workerKeepOpenReason(resource) === 'user_kept'
  )
}

function endsExternalTerminal(
  resource: WorkerTerminalResourceRow,
  params: DeadWorkerTerminalRelease | ProvenExitedWorkerTerminalRelease
): boolean {
  return (
    'allowExternal' in params &&
    params.allowExternal === true &&
    resource.ownership_state === 'external'
  )
}

/** Marks a resource whose process is proven gone released, inside the caller's transaction. */
export function releaseDeadWorkerTerminalInTransaction(
  database: OrchestrationDb,
  params: DeadWorkerTerminalRelease | ProvenExitedWorkerTerminalRelease
): WorkerTerminalResourceRow {
  const resource = database.workerTerminals.getWorkerTerminalResource(params.resourceId)
  if (!resource) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Worker terminal resource ${params.resourceId} was not found.`
    )
  }
  const priorOwners = parseWorkerTerminalPriorOwnerIds(resource.prior_owner_dispatch_ids)
  const requesterSettled = isWorkerSettled(database, params.requestingDispatchId)
  const ownerSettled = isWorkerSettled(database, resource.owner_dispatch_id)
  // Identity only: the saved output can be large and is never needed here.
  const archive = database.db
    .prepare('SELECT resource_id FROM worker_terminal_archives WHERE dispatch_id = ?')
    .get(resource.owner_dispatch_id)
  const isOwner = resource.owner_dispatch_id === params.requestingDispatchId
  // A proven-exit settle records output from saved state, whatever the request state; only the owner may.
  const deriveOutput = 'output' in params ? params.output : null
  const recordsOutput = !archive && isOwner && deriveOutput !== null
  const expected = 'expected' in params ? params.expected : null
  const clearsKeep = clearsUserKeep(resource, params)
  const endsExternal = endsExternalTerminal(resource, params)
  const unchanged =
    !expected ||
    (isWorkerTerminalAsSeen(resource, expected) &&
      (expected.releaseAttempt === undefined ||
        readWorkerTerminalReleaseAttempt(database, resource.id) === expected.releaseAttempt))
  if (
    !requesterSettled ||
    !ownerSettled ||
    !unchanged ||
    !mayAskForRelease(priorOwners, params.requestingDispatchId, {
      isOwner,
      isProvenExit: expected !== null
    }) ||
    resource.process_incarnation !== params.processIncarnation ||
    !isOutputAccountedFor(resource, archive?.resource_id, { isOwner, recordsOutput }) ||
    (decideWorkerTerminalRelease(resource).action !== 'proceed' && !clearsKeep && !endsExternal)
  ) {
    return resource
  }
  const output = recordsOutput ? deriveOutput(resource) : null
  if (output) {
    database.terminalArchives.storeWorkerTerminalArchive({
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
  return database.workerTerminals.getWorkerTerminalResource(params.resourceId) ?? resource
}

export class WorkerTerminalReleaseStore extends OrchestrationStore {
  /** Settle a resource whose exact process is proven gone, recording where its output lives if nothing has yet. */
  settleDeadWorkerTerminalRelease(
    params: ProvenExitedWorkerTerminalRelease
  ):
    | { disposition: 'released'; resource: WorkerTerminalResourceRow }
    | { disposition: 'already_released'; resource: WorkerTerminalResourceRow }
    | { disposition: 'retained'; resource: WorkerTerminalResourceRow } {
    return notifyCrewIfReleaseMoved(
      this.orchestration,
      params.resourceId,
      () => {
        this.db.exec('BEGIN IMMEDIATE')
        try {
          // Only the call that makes the transition reports it; a concurrent loser sees the winner's row.
          const before = this.orchestration.workerTerminals.getWorkerTerminalResource(
            params.resourceId
          )
          if (before?.release_state === 'released') {
            this.db.exec('COMMIT')
            return { disposition: 'already_released', resource: before }
          }
          const resource = releaseDeadWorkerTerminalInTransaction(this.orchestration, params)
          this.db.exec('COMMIT')
          return resource.release_state === 'released'
            ? { disposition: 'released', resource }
            : { disposition: 'retained', resource }
        } catch (error) {
          this.db.exec('ROLLBACK')
          throw error
        }
      },
      (result) => result.resource.release_state
    )
  }

  /** One transaction, so a sweep's page wakes Crew readers once rather than once per row. */
  settleDeadWorkerTerminalReleases(releases: readonly SweptDeadWorkerTerminalRelease[]): number {
    return this.notifyCrewAfter('settleDeadWorkerTerminalReleases', releases, () =>
      runInImmediateTransaction(
        this.orchestration,
        () =>
          releases.filter(
            (release) =>
              canSettleSweptDeadWorkerTerminal(
                this.orchestration,
                this.orchestration.workerTerminals.getWorkerTerminalResource(release.resourceId),
                release
              ) &&
              releaseDeadWorkerTerminalInTransaction(this.orchestration, release).release_state ===
                'released'
          ).length
      )
    )
  }

  listSettledWorkerTerminalsStillOwned(
    afterOwnerDispatchId: string,
    limit: number,
    updatedBefore: string
  ): (WorkerTerminalResourceRow & { eligible: number })[] {
    return listSettledWorkerTerminalsStillOwned(
      this.orchestration,
      afterOwnerDispatchId,
      limit,
      updatedBefore
    )
  }

  requestWorkerTerminalRelease(
    dispatchId: string,
    options?: WorkerTerminalReleaseOptions
  ):
    | { disposition: 'requested'; resource: WorkerTerminalResourceRow }
    | { disposition: 'released'; resource: null }
    | { disposition: 'already_released'; resource: WorkerTerminalResourceRow | null }
    | {
        disposition: 'retained'
        resource: WorkerTerminalResourceRow | null
        reason: WorkerTerminalRetainedReason
        /** The keep-open revision the release's exit proof speaks for. */
        attempt?: number
      } {
    const result = requestWorkerTerminalRelease(this.orchestration, dispatchId, options)
    if (result.disposition === 'released') {
      this.orchestration.crewChanges.notify(
        scopedCrewChange(['topology'], { dispatchIds: new Set([dispatchId]) })
      )
    }
    return result
  }
}
