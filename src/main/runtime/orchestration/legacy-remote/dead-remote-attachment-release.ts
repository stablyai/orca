import {
  decideWorkerTerminalRelease,
  WORKER_SETTLED_STATES,
  WORKER_TERMINAL_RELEASABLE_ROW_SQL,
  type WorkerTerminalArchiveKind,
  type WorkerTerminalArchiveStatus,
  type WorkerTerminalResourceRow
} from '../terminal-authority/release/worker-terminal-ownership'
import type { OrchestrationDb } from '../db/orchestration-db'
import { readWorkerTerminalReleaseAttempt } from '../db/worker-terminal/worker-terminal-release-attempt'
import { OrchestrationError } from '../orchestration-error'

export type DeadRemoteAttachmentTerminalOutput = {
  kind: WorkerTerminalArchiveKind
  content: string
  archiveSource: string
  archiveStatus: WorkerTerminalArchiveStatus
}

export type ProvenExitedRemoteAttachmentRelease = {
  dispatchId: string
  resourceId: string | null
  processIncarnation: string | null
  /** Only set when Home already settled the Dispatch and this host proved the recorded process exited. */
  settleActiveAttachmentTo?: 'abandoned' | 'stopped'
  expected?: Pick<
    WorkerTerminalResourceRow,
    'owner_dispatch_id' | 'host_scope' | 'release_state' | 'retained_reason'
  > & { releaseAttempt?: number }
  output?: (resource: WorkerTerminalResourceRow) => DeadRemoteAttachmentTerminalOutput
}

export type DeadRemoteAttachmentRelease =
  | { disposition: 'released'; resource: WorkerTerminalResourceRow | null }
  | { disposition: 'already_released'; resource: WorkerTerminalResourceRow | null }
  | { disposition: 'retained'; resource: WorkerTerminalResourceRow | null }

/** Settle a remote attachment whose exact process is proven gone, preserving saved output references (#49602). */
export function settleDeadRemoteAttachment(
  orchestration: OrchestrationDb,
  params: ProvenExitedRemoteAttachmentRelease
): DeadRemoteAttachmentRelease {
  orchestration.db.exec('BEGIN IMMEDIATE')
  try {
    const attachment = orchestration.remoteAttachments.getRemoteDispatchAttachment(
      params.dispatchId
    )
    if (!attachment) {
      throw new OrchestrationError(
        'dispatch_not_found',
        `Remote Dispatch ${params.dispatchId} was not found.`
      )
    }
    const settlingActive =
      params.settleActiveAttachmentTo !== undefined &&
      (attachment.state === 'ready' || attachment.state === 'stop_unknown')
    if (!WORKER_SETTLED_STATES.includes(attachment.state) && !settlingActive) {
      const resource = params.resourceId
        ? (orchestration.workerTerminals.getWorkerTerminalResource(params.resourceId) ?? null)
        : null
      orchestration.db.exec('COMMIT')
      return { disposition: 'retained', resource }
    }
    if (attachment.stage === 'released') {
      const resource = params.resourceId
        ? (orchestration.workerTerminals.getWorkerTerminalResource(params.resourceId) ?? null)
        : null
      orchestration.db.exec('COMMIT')
      return { disposition: 'already_released', resource }
    }
    // Keep terminal_handle when settling an owned resource so post-release archive reads keep working.
    const markAttachmentReleased = (clearHandle: boolean): void => {
      const clearFlag = clearHandle ? 1 : 0
      if (settlingActive && params.settleActiveAttachmentTo) {
        orchestration.db
          .prepare(
            `UPDATE remote_dispatch_attachments
             SET state = ?, stage = 'released', capability_hash = NULL,
                 terminal_handle = CASE WHEN ? = 1 THEN NULL ELSE terminal_handle END,
                 settled_at = COALESCE(settled_at, datetime('now')),
                 updated_at = datetime('now')
             WHERE dispatch_id = ? AND state IN ('ready', 'stop_unknown')`
          )
          .run(params.settleActiveAttachmentTo, clearFlag, params.dispatchId)
      } else {
        orchestration.db
          .prepare(
            `UPDATE remote_dispatch_attachments
             SET stage = 'released',
                 terminal_handle = CASE WHEN ? = 1 THEN NULL ELSE terminal_handle END,
                 updated_at = datetime('now')
             WHERE dispatch_id = ? AND stage <> 'released'`
          )
          .run(clearFlag, params.dispatchId)
      }
    }
    if (params.resourceId === null) {
      if (
        orchestration.workerTerminals.getWorkerTerminalResourceByOwner(params.dispatchId) ||
        orchestration.workerTerminals.getWorkerTerminalResourceFormerlyOwnedBy(params.dispatchId) ||
        !params.processIncarnation ||
        attachment.process_incarnation !== params.processIncarnation
      ) {
        orchestration.db.exec('COMMIT')
        return { disposition: 'retained', resource: null }
      }
      markAttachmentReleased(true)
      orchestration.db.exec('COMMIT')
      return { disposition: 'released', resource: null }
    }
    const resource = orchestration.workerTerminals.getWorkerTerminalResource(params.resourceId)
    if (!resource) {
      orchestration.db.exec('COMMIT')
      return { disposition: 'retained', resource: null }
    }
    if (resource.release_state === 'released') {
      markAttachmentReleased(false)
      orchestration.db.exec('COMMIT')
      return { disposition: 'already_released', resource }
    }
    const expected = params.expected ?? null
    const unchanged =
      !expected ||
      (resource.owner_dispatch_id === expected.owner_dispatch_id &&
        resource.host_scope === expected.host_scope &&
        resource.release_state === expected.release_state &&
        resource.retained_reason === expected.retained_reason &&
        (expected.releaseAttempt === undefined ||
          readWorkerTerminalReleaseAttempt(orchestration, resource.id) === expected.releaseAttempt))
    const archive = orchestration.db
      .prepare('SELECT resource_id FROM worker_terminal_archives WHERE dispatch_id = ?')
      .get(resource.owner_dispatch_id)
    const archiveResourceId =
      archive && typeof archive === 'object' && 'resource_id' in archive
        ? archive.resource_id
        : undefined
    if (
      !unchanged ||
      resource.owner_dispatch_id !== params.dispatchId ||
      !params.processIncarnation ||
      resource.process_incarnation !== params.processIncarnation ||
      (archive && archiveResourceId !== resource.id) ||
      decideWorkerTerminalRelease(resource).action !== 'proceed'
    ) {
      orchestration.db.exec('COMMIT')
      return { disposition: 'retained', resource }
    }
    const output = !archive && params.output ? params.output(resource) : null
    if (output) {
      orchestration.terminalArchives.storeWorkerTerminalArchive({
        dispatchId: resource.owner_dispatch_id,
        resourceId: resource.id,
        kind: output.kind,
        content: output.content
      })
    }
    const updated = orchestration.db
      .prepare(
        `UPDATE worker_terminal_resources
         SET release_state = 'released', ownership_state = 'released', retained_reason = NULL,
             auto_release_at = NULL, archive_source = COALESCE(?, archive_source),
             archive_status = COALESCE(?, archive_status),
             release_requested_at = COALESCE(release_requested_at, datetime('now')),
             release_completed_at = datetime('now'), release_error = NULL,
             updated_at = datetime('now')
         WHERE id = ? AND process_incarnation = ? AND ${WORKER_TERMINAL_RELEASABLE_ROW_SQL}`
      )
      .run(
        output?.archiveSource ?? null,
        output?.archiveStatus ??
          (archive ? null : ('unavailable' satisfies WorkerTerminalArchiveStatus)),
        resource.id,
        params.processIncarnation
      )
    if (updated.changes === 0) {
      orchestration.db.exec('COMMIT')
      return {
        disposition: 'retained',
        resource: orchestration.workerTerminals.getWorkerTerminalResource(resource.id) ?? resource
      }
    }
    markAttachmentReleased(false)
    orchestration.db.exec('COMMIT')
    return {
      disposition: 'released',
      resource: orchestration.workerTerminals.getWorkerTerminalResource(resource.id) ?? resource
    }
  } catch (error) {
    orchestration.db.exec('ROLLBACK')
    throw error
  }
}
