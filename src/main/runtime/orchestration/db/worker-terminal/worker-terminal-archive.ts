import type {
  WorkerTerminalArchiveKind,
  WorkerTerminalResourceRow,
  WorkerTerminalArchiveRow,
  WorkerTerminalArchiveStatus,
  WorkerKeepOpenReason,
  WorkerTerminalRetainedReason
} from '../../terminal-authority/release/worker-terminal-ownership'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'
import { retainTerminalResourceInTransaction } from './worker-terminal-retain'
import { readWorkerTerminalReleaseAttempt } from './worker-terminal-release-attempt'

export function storeWorkerTerminalArchive(
  this: OrchestrationDb,
  params: {
    dispatchId: string
    resourceId: string
    kind: WorkerTerminalArchiveKind
    content: string
  }
): void {
  this.db
    .prepare(
      `INSERT INTO worker_terminal_archives (dispatch_id, resource_id, kind, content)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(dispatch_id) DO UPDATE SET
         resource_id = excluded.resource_id, kind = excluded.kind, content = excluded.content`
    )
    .run(params.dispatchId, params.resourceId, params.kind, params.content)
}

/** Stop closes the terminal; record where its output lives so a later release has a reference to settle with. */
export function storeWorkerTerminalArchiveBeforeStop(
  this: OrchestrationDb,
  params: {
    dispatchId: string
    resourceId: string
    kind: WorkerTerminalArchiveKind
    content: string
    archiveSource: 'transcript' | 'terminal'
    archiveStatus: WorkerTerminalArchiveStatus
  }
): void {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const { changes } = this.db
      .prepare(
        `UPDATE worker_terminal_resources
         SET archive_source = ?, archive_status = ?, updated_at = datetime('now')
         WHERE id = ? AND owner_dispatch_id = ? AND ownership_state = 'owned'
           AND release_state IN ('not_requested', 'retained')`
      )
      .run(params.archiveSource, params.archiveStatus, params.resourceId, params.dispatchId)
    if (changes > 0) {
      this.storeWorkerTerminalArchive(params)
    }
    this.db.exec('COMMIT')
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

type ReleaseCommitParams = {
  dispatchId: string
  resourceId: string
  kind?: WorkerTerminalArchiveKind
  content?: string
  archiveSource: 'transcript' | 'terminal'
  archiveStatus: WorkerTerminalArchiveStatus
}

export type AdmittedReleaseCommit = {
  outcome: 'committed' | 'retry_releasing' | 'refused'
  resource: WorkerTerminalResourceRow
}

export function commitWorkerTerminalArchiveForRelease(
  this: OrchestrationDb,
  params: ReleaseCommitParams
): WorkerTerminalResourceRow {
  return commitArchiveForRelease.call(this, params).resource
}

/** The commit of a release admitted at `expectedAttempt`: a keep-open since refuses it in any state, so a refusal never reads as a retry. */
export function commitAdmittedWorkerTerminalRelease(
  this: OrchestrationDb,
  params: ReleaseCommitParams & { expectedAttempt: number }
): AdmittedReleaseCommit {
  return commitArchiveForRelease.call(this, params, params.expectedAttempt)
}

function commitArchiveForRelease(
  this: OrchestrationDb,
  params: ReleaseCommitParams,
  expectedAttempt?: number
): AdmittedReleaseCommit {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const resource = this.getWorkerTerminalResource(params.resourceId)
    if (!resource) {
      throw new OrchestrationError(
        'dispatch_not_found',
        `Worker terminal resource ${params.resourceId} was not found.`
      )
    }
    const admitted =
      resource.owner_dispatch_id === params.dispatchId &&
      resource.ownership_state === 'owned' &&
      (expectedAttempt === undefined ||
        readWorkerTerminalReleaseAttempt(this, resource.id) === expectedAttempt)
    let outcome: AdmittedReleaseCommit['outcome'] = 'refused'
    if (admitted && resource.release_state === 'requested') {
      if (params.kind && params.content !== undefined) {
        this.storeWorkerTerminalArchive({
          dispatchId: params.dispatchId,
          resourceId: params.resourceId,
          kind: params.kind,
          content: params.content
        })
      }
      const archive = this.getWorkerTerminalArchive(params.dispatchId)
      if (!archive || archive.resource_id !== params.resourceId) {
        throw new OrchestrationError(
          'archive_failed',
          `Output could not be preserved for Dispatch ${params.dispatchId}; the terminal was retained.`
        )
      }
      this.db
        .prepare(
          `UPDATE worker_terminal_resources
           SET release_state = 'releasing', archive_source = ?, archive_status = ?,
               updated_at = datetime('now')
           WHERE id = ? AND owner_dispatch_id = ? AND ownership_state = 'owned'
             AND release_state = 'requested'`
        )
        .run(params.archiveSource, params.archiveStatus, params.resourceId, params.dispatchId)
      outcome = 'committed'
    } else if (admitted && resource.release_state === 'releasing') {
      outcome = 'retry_releasing'
    }
    // Nothing is written unless committed, so the locked row is current for the other outcomes.
    const updated =
      outcome === 'committed' ? this.getWorkerTerminalResource(params.resourceId) : undefined
    this.db.exec('COMMIT')
    return { outcome, resource: updated ?? resource }
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

export function getWorkerTerminalArchive(
  this: OrchestrationDb,
  dispatchId: string
): WorkerTerminalArchiveRow | undefined {
  return this.db
    .prepare('SELECT * FROM worker_terminal_archives WHERE dispatch_id = ?')
    .get(dispatchId) as WorkerTerminalArchiveRow | undefined
}

/** Existence only; rows written before references can still hold a saved copy until it is removed. */
export function hasWorkerTerminalArchive(this: OrchestrationDb, dispatchId: string): boolean {
  return Boolean(
    this.db.prepare('SELECT 1 FROM worker_terminal_archives WHERE dispatch_id = ?').get(dispatchId)
  )
}

/** `owner`, when given, fences the write to that dispatch's custody: a transferred row is left alone. */
export function settleWorkerTerminalRelease(
  this: OrchestrationDb,
  resourceId: string,
  owner?: string
): WorkerTerminalResourceRow {
  this.db
    .prepare(
      `UPDATE worker_terminal_resources
       SET release_state = 'released', ownership_state = 'released',
           release_completed_at = datetime('now'), release_error = NULL,
           updated_at = datetime('now')
       WHERE id = ? AND release_state IN ('requested', 'releasing', 'unknown')
         AND (? IS NULL OR owner_dispatch_id = ?)`
    )
    .run(resourceId, owner ?? null, owner ?? null)
  return this.getWorkerTerminalResource(resourceId) as WorkerTerminalResourceRow
}

export function markWorkerTerminalReleaseUnknown(
  this: OrchestrationDb,
  resourceId: string,
  reason: string,
  owner?: string
): WorkerTerminalResourceRow {
  this.db
    .prepare(
      `UPDATE worker_terminal_resources
       SET release_state = 'unknown', release_error = ?, updated_at = datetime('now')
       WHERE id = ? AND release_state IN ('requested', 'releasing')
         AND (? IS NULL OR owner_dispatch_id = ?)`
    )
    .run(reason, resourceId, owner ?? null, owner ?? null)
  return this.getWorkerTerminalResource(resourceId) as WorkerTerminalResourceRow
}

export function revertWorkerTerminalReleaseToRetained(
  this: OrchestrationDb,
  resourceId: string,
  reason: WorkerTerminalRetainedReason,
  owner?: string
): WorkerTerminalResourceRow {
  this.db
    .prepare(
      `UPDATE worker_terminal_resources
       SET release_state = 'retained', retained_reason = ?, updated_at = datetime('now')
       WHERE id = ? AND release_state IN ('requested', 'releasing')
         AND (? IS NULL OR owner_dispatch_id = ?)`
    )
    .run(reason, resourceId, owner ?? null, owner ?? null)
  return this.getWorkerTerminalResource(resourceId) as WorkerTerminalResourceRow
}

type WorkerTerminalRetainResult =
  | { disposition: 'retained'; resource: WorkerTerminalResourceRow }
  | { disposition: 'already_released'; resource: WorkerTerminalResourceRow }
  | { disposition: 'release_committed'; resource: WorkerTerminalResourceRow }
  | { disposition: 'no_owned_resource'; resource: null }

export function retainWorkerTerminalResource(
  this: OrchestrationDb,
  dispatchId: string,
  reason?: WorkerKeepOpenReason
): WorkerTerminalRetainResult {
  return retainOwnedTerminalResource(
    this,
    dispatchId,
    () => {
      const dispatch = this.getDispatchContextById(dispatchId)
      if (!dispatch) {
        throw new OrchestrationError('dispatch_not_found', `Dispatch ${dispatchId} was not found.`)
      }
      const worker = this.getWorkerDispatch(dispatchId)
      if (!worker && !['completed', 'failed', 'circuit_broken'].includes(dispatch.status)) {
        throw new OrchestrationError(
          'dispatch_inactive',
          `Dispatch ${dispatchId} is ${dispatch.status}; only a settled dispatch can retain.`
        )
      }
    },
    reason
  )
}

/** The execution host's half of a forwarded worker-keep-open. */
export function retainRemoteAttachmentTerminalResource(
  this: OrchestrationDb,
  dispatchId: string
): WorkerTerminalRetainResult {
  return retainOwnedTerminalResource(this, dispatchId, () => {
    if (!this.getRemoteDispatchAttachment(dispatchId)) {
      throw new OrchestrationError(
        'dispatch_not_found',
        `Remote Dispatch ${dispatchId} was not found.`
      )
    }
  })
}

function retainOwnedTerminalResource(
  database: OrchestrationDb,
  dispatchId: string,
  assertRetainable: () => void,
  reason?: WorkerKeepOpenReason
): WorkerTerminalRetainResult {
  database.db.exec('BEGIN IMMEDIATE')
  try {
    assertRetainable()
    const resource = database.getWorkerTerminalResourceByOwner(dispatchId)
    if (!resource) {
      database.db.exec('COMMIT')
      return { disposition: 'no_owned_resource', resource: null }
    }
    if (resource.release_state === 'released') {
      database.db.exec('COMMIT')
      return { disposition: 'already_released', resource }
    }
    const retained = retainTerminalResourceInTransaction(
      database,
      resource.id,
      dispatchId,
      undefined,
      reason
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row was read under this transaction's write lock, so it still exists.
    const updated = database.getWorkerTerminalResource(resource.id) as WorkerTerminalResourceRow
    database.db.exec('COMMIT')
    return retained
      ? { disposition: 'retained', resource: updated }
      : { disposition: 'release_committed', resource: updated }
  } catch (error) {
    database.db.exec('ROLLBACK')
    throw error
  }
}

export type WorkerTerminalArchiveMethods = {
  storeWorkerTerminalArchive: typeof storeWorkerTerminalArchive
  storeWorkerTerminalArchiveBeforeStop: typeof storeWorkerTerminalArchiveBeforeStop
  commitWorkerTerminalArchiveForRelease: typeof commitWorkerTerminalArchiveForRelease
  commitAdmittedWorkerTerminalRelease: typeof commitAdmittedWorkerTerminalRelease
  getWorkerTerminalArchive: typeof getWorkerTerminalArchive
  hasWorkerTerminalArchive: typeof hasWorkerTerminalArchive
  settleWorkerTerminalRelease: typeof settleWorkerTerminalRelease
  markWorkerTerminalReleaseUnknown: typeof markWorkerTerminalReleaseUnknown
  revertWorkerTerminalReleaseToRetained: typeof revertWorkerTerminalReleaseToRetained
  retainWorkerTerminalResource: typeof retainWorkerTerminalResource
  retainRemoteAttachmentTerminalResource: typeof retainRemoteAttachmentTerminalResource
}

export function attachWorkerTerminalArchive(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    storeWorkerTerminalArchive,
    storeWorkerTerminalArchiveBeforeStop,
    commitWorkerTerminalArchiveForRelease,
    commitAdmittedWorkerTerminalRelease,
    getWorkerTerminalArchive,
    hasWorkerTerminalArchive,
    settleWorkerTerminalRelease,
    markWorkerTerminalReleaseUnknown,
    revertWorkerTerminalReleaseToRetained,
    retainWorkerTerminalResource,
    retainRemoteAttachmentTerminalResource
  })
}
