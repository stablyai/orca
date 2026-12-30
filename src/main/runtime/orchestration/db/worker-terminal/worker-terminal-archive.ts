import { retentionSource } from './worker-retention'
import { notifyCrewIfReleaseMoved } from '../../crew/crew-mutation-notifications'
import { OrchestrationStore } from '../orchestration-store'
import type {
  WorkerTerminalArchiveKind,
  WorkerTerminalResourceRow,
  WorkerTerminalArchiveRow,
  WorkerTerminalArchiveStatus,
  WorkerKeepOpenReason,
  WorkerTerminalRetainedReason
} from '../../terminal-authority/release/worker-terminal-ownership'
import { OrchestrationError } from '../../orchestration-error'
import { everyColumnOf } from '../row-column-lists'
import type { OrchestrationDb } from '../orchestration-db'
import { retainTerminalResourceInTransaction } from './worker-terminal-retain'

const ARCHIVE_COLUMNS = everyColumnOf<WorkerTerminalArchiveRow>()([
  'dispatch_id',
  'resource_id',
  'kind',
  'content',
  'created_at'
])

type WorkerTerminalRetainResult =
  | { disposition: 'retained'; resource: WorkerTerminalResourceRow }
  | { disposition: 'already_released'; resource: WorkerTerminalResourceRow }
  | { disposition: 'release_committed'; resource: WorkerTerminalResourceRow }
  | { disposition: 'no_owned_resource'; resource: null }

function retainOwnedTerminalResource(
  database: OrchestrationDb,
  dispatchId: string,
  assertRetainable: () => void,
  reason?: WorkerKeepOpenReason,
  source?: 'default' | 'explicit'
): WorkerTerminalRetainResult {
  database.db.exec('BEGIN IMMEDIATE')
  try {
    assertRetainable()
    const resource = database.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
    let result: WorkerTerminalRetainResult
    if (!resource) {
      result = { disposition: 'no_owned_resource', resource: null }
    } else if (resource.release_state === 'released') {
      result = { disposition: 'already_released', resource }
    } else {
      const retained = retainTerminalResourceInTransaction(
        database,
        resource.id,
        dispatchId,
        undefined,
        reason
      )
      if (
        retained &&
        source &&
        resource.ownership_state === 'owned' &&
        resource.retained_reason !== 'user_kept'
      ) {
        const previous = retentionSource(resource)
        // A late default cannot turn a deliberate or ambiguous keep into a release suggestion.
        if (source === 'explicit' || previous !== 'unknown') {
          database.db
            .prepare(
              `UPDATE worker_dispatches SET start_options = json_set(start_options, '$.retention',
                 json_object('resource', ?, 'source', ?, 'attempt',
                   (SELECT attempt FROM worker_terminal_release_attempts WHERE resource_id = ?)))
               WHERE dispatch_id = ? AND json_valid(start_options)`
            )
            .run(
              resource.id,
              previous === 'explicit' ? previous : source,
              resource.id,
              resource.origin_dispatch_id
            )
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row was read under this transaction's write lock, so it still exists.
      const updated = database.workerTerminals.getWorkerTerminalResource(
        resource.id
      ) as WorkerTerminalResourceRow
      result = retained
        ? { disposition: 'retained', resource: updated }
        : { disposition: 'release_committed', resource: updated }
    }
    database.db.exec('COMMIT')
    return result
  } catch (error) {
    database.db.exec('ROLLBACK')
    throw error
  }
}

export class WorkerTerminalArchiveStore extends OrchestrationStore {
  storeWorkerTerminalArchive(params: {
    dispatchId: string
    resourceId: string
    kind: WorkerTerminalArchiveKind
    content: string
  }): void {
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
  storeWorkerTerminalArchiveBeforeStop(params: {
    dispatchId: string
    resourceId: string
    kind: WorkerTerminalArchiveKind
    content: string
    archiveSource: 'transcript' | 'terminal'
    archiveStatus: WorkerTerminalArchiveStatus
  }): void {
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

  commitWorkerTerminalArchiveForRelease(params: {
    dispatchId: string
    resourceId: string
    kind?: WorkerTerminalArchiveKind
    content?: string
    archiveSource: 'transcript' | 'terminal'
    archiveStatus: WorkerTerminalArchiveStatus
  }): WorkerTerminalResourceRow {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const resource = this.orchestration.workerTerminals.getWorkerTerminalResource(
        params.resourceId
      )
      if (!resource) {
        throw new OrchestrationError(
          'dispatch_not_found',
          `Worker terminal resource ${params.resourceId} was not found.`
        )
      }
      if (
        resource.owner_dispatch_id === params.dispatchId &&
        resource.ownership_state === 'owned' &&
        resource.release_state === 'requested'
      ) {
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
      }
      const updated = this.orchestration.workerTerminals.getWorkerTerminalResource(
        params.resourceId
      )!
      this.db.exec('COMMIT')
      return updated
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  getWorkerTerminalArchive(dispatchId: string): WorkerTerminalArchiveRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit columns match WorkerTerminalArchiveRow.
    return this.db
      .prepare(`SELECT ${ARCHIVE_COLUMNS} FROM worker_terminal_archives WHERE dispatch_id = ?`)
      .get(dispatchId) as WorkerTerminalArchiveRow | undefined
  }

  /** Existence only; rows written before references can still hold a saved copy until it is removed. */
  hasWorkerTerminalArchive(dispatchId: string): boolean {
    return Boolean(
      this.db
        .prepare('SELECT 1 FROM worker_terminal_archives WHERE dispatch_id = ?')
        .get(dispatchId)
    )
  }

  /** `owner`, when given, fences the write to that dispatch's custody: a transferred row is left alone. */
  settleWorkerTerminalRelease(resourceId: string, owner?: string): WorkerTerminalResourceRow {
    return notifyCrewIfReleaseMoved(
      this.orchestration,
      resourceId,
      () => {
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
        return this.orchestration.workerTerminals.getWorkerTerminalResource(resourceId)!
      },
      (resource) => resource.release_state
    )
  }

  markWorkerTerminalReleaseUnknown(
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
    return this.orchestration.workerTerminals.getWorkerTerminalResource(resourceId)!
  }

  revertWorkerTerminalReleaseToRetained(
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
    return this.orchestration.workerTerminals.getWorkerTerminalResource(resourceId)!
  }

  retainWorkerTerminalResource(
    dispatchId: string,
    reason?: WorkerKeepOpenReason,
    source?: 'default' | 'explicit'
  ): WorkerTerminalRetainResult {
    return retainOwnedTerminalResource(
      this.orchestration,
      dispatchId,
      () => {
        const dispatch = this.orchestration.dispatches.getDispatchContextById(dispatchId)
        if (!dispatch) {
          throw new OrchestrationError(
            'dispatch_not_found',
            `Dispatch ${dispatchId} was not found.`
          )
        }
        const worker = this.orchestration.workerDispatches.getWorkerDispatch(dispatchId)
        if (!worker && !['completed', 'failed', 'circuit_broken'].includes(dispatch.status)) {
          throw new OrchestrationError(
            'dispatch_inactive',
            `Dispatch ${dispatchId} is ${dispatch.status}; only a settled dispatch can retain.`
          )
        }
      },
      reason,
      source
    )
  }

  /** The execution host's half of a forwarded worker-keep-open. */
  retainRemoteAttachmentTerminalResource(dispatchId: string): WorkerTerminalRetainResult {
    return retainOwnedTerminalResource(this.orchestration, dispatchId, () => {
      if (!this.orchestration.remoteAttachments.getRemoteDispatchAttachment(dispatchId)) {
        throw new OrchestrationError(
          'dispatch_not_found',
          `Remote Dispatch ${dispatchId} was not found.`
        )
      }
    })
  }
}
