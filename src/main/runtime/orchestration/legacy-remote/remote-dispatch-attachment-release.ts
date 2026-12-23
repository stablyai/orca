import {
  decideWorkerTerminalRelease,
  WORKER_SETTLED_STATES,
  WORKER_TERMINAL_RELEASABLE_ROW_SQL,
  type WorkerTerminalArchiveKind,
  type WorkerTerminalArchiveStatus,
  type WorkerTerminalResourceRow,
  type WorkerTerminalRetainedReason
} from '../terminal-authority/release/worker-terminal-ownership'
import { canReleaseRemoteAttachmentWithoutOwnedTerminal } from '../terminal-authority/release/terminal-less-worker-release'
import { readWorkerTerminalReleaseAttempt } from '../db/worker-terminal/worker-terminal-release-attempt'
import { OrchestrationError } from '../orchestration-error'
import type { OrchestrationDb } from '../db/orchestration-db'

export function requestRemoteAttachmentTerminalRelease(
  this: OrchestrationDb,
  dispatchId: string,
  // Recovery resumes a committed request; it must not revive one a retain or takeover replaced.
  mode: 'interactive' | 'recovery' = 'interactive'
):
  | { disposition: 'requested'; resource: WorkerTerminalResourceRow }
  | { disposition: 'released'; resource: null }
  | { disposition: 'already_released'; resource: WorkerTerminalResourceRow | null }
  | {
      disposition: 'retained'
      resource: WorkerTerminalResourceRow | null
      reason: WorkerTerminalRetainedReason
      /** Only on a stopped or abandoned attachment's own row: the keep-open revision its exit proof speaks for. */
      attempt?: number
    } {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const attachment = this.getRemoteDispatchAttachment(dispatchId)
    if (!attachment) {
      throw new OrchestrationError(
        'dispatch_not_found',
        `Remote Dispatch ${dispatchId} was not found.`
      )
    }
    if (!WORKER_SETTLED_STATES.includes(attachment.state)) {
      throw new OrchestrationError(
        'dispatch_inactive',
        `Remote Dispatch ${dispatchId} is ${attachment.state}; only a settled worker can release. Use worker-stop to cancel an active worker.`
      )
    }
    const resource = this.getWorkerTerminalResourceByOwner(dispatchId)
    if (!resource) {
      const transferred = this.getWorkerTerminalResourceFormerlyOwnedBy(dispatchId)
      if (transferred) {
        this.db.exec('COMMIT')
        return { disposition: 'retained', resource: transferred, reason: 'ownership_transferred' }
      }
      if (attachment.stage === 'released') {
        this.db.exec('COMMIT')
        return { disposition: 'already_released', resource: null }
      }
      if (mode === 'recovery' || !canReleaseRemoteAttachmentWithoutOwnedTerminal(attachment)) {
        this.db.exec('COMMIT')
        return { disposition: 'retained', resource: null, reason: 'no_owned_resource' }
      }
      this.db
        .prepare(
          `UPDATE remote_dispatch_attachments
           SET stage = 'released', terminal_handle = NULL, updated_at = datetime('now')
           WHERE dispatch_id = ? AND stage <> 'released'`
        )
        .run(dispatchId)
      this.db.exec('COMMIT')
      return { disposition: 'released', resource: null }
    }
    const decision = decideWorkerTerminalRelease(resource)
    if (decision.action === 'already_released') {
      this.db.exec('COMMIT')
      return { disposition: 'already_released', resource }
    }
    if (attachment.state === 'stopped' || attachment.state === 'abandoned') {
      const attempt = readWorkerTerminalReleaseAttempt(this, resource.id)
      this.db.exec('COMMIT')
      return { disposition: 'retained', resource, reason: 'identity_unproven', attempt }
    }
    if (decision.action === 'retained') {
      this.db.exec('COMMIT')
      return { disposition: 'retained', resource, reason: decision.reason }
    }
    if (
      mode === 'recovery' &&
      resource.release_state !== 'requested' &&
      resource.release_state !== 'releasing'
    ) {
      this.db.exec('COMMIT')
      return {
        disposition: 'retained',
        resource,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retained_reason is only ever written from WorkerTerminalRetainedReason values.
        reason: (resource.retained_reason as WorkerTerminalRetainedReason) ?? 'identity_unproven'
      }
    }
    this.db
      .prepare(
        `UPDATE worker_terminal_resources
         SET release_state = CASE
               WHEN release_state = 'releasing' THEN 'releasing'
               ELSE 'requested'
             END,
             retained_reason = NULL,
             auto_release_at = CASE WHEN ? THEN auto_release_at ELSE NULL END,
             release_requested_at = COALESCE(release_requested_at, datetime('now')),
             release_error = NULL, updated_at = datetime('now')
         WHERE id = ? AND ${WORKER_TERMINAL_RELEASABLE_ROW_SQL}`
      )
      .run(mode === 'recovery' ? 1 : 0, resource.id)
    this.db.exec('COMMIT')
    return {
      disposition: 'requested',
      resource: this.getWorkerTerminalResource(resource.id) as WorkerTerminalResourceRow
    }
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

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

/** Settle a remote attachment whose exact process is proven gone, preserving saved output references (#49602). */
export function settleDeadRemoteAttachmentTerminalRelease(
  this: OrchestrationDb,
  params: ProvenExitedRemoteAttachmentRelease
):
  | { disposition: 'released'; resource: WorkerTerminalResourceRow | null }
  | { disposition: 'already_released'; resource: WorkerTerminalResourceRow | null }
  | { disposition: 'retained'; resource: WorkerTerminalResourceRow | null } {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const attachment = this.getRemoteDispatchAttachment(params.dispatchId)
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
        ? (this.getWorkerTerminalResource(params.resourceId) ?? null)
        : null
      this.db.exec('COMMIT')
      return { disposition: 'retained', resource }
    }
    if (attachment.stage === 'released') {
      const resource = params.resourceId
        ? (this.getWorkerTerminalResource(params.resourceId) ?? null)
        : null
      this.db.exec('COMMIT')
      return { disposition: 'already_released', resource }
    }
    // Keep terminal_handle when settling an owned resource so post-release archive reads keep working.
    const markAttachmentReleased = (clearHandle: boolean): void => {
      const clearFlag = clearHandle ? 1 : 0
      if (settlingActive && params.settleActiveAttachmentTo) {
        this.db
          .prepare(
            `UPDATE remote_dispatch_attachments
             SET state = ?, stage = 'released', capability_hash = NULL,
                 terminal_handle = CASE WHEN ? = 1 THEN NULL ELSE terminal_handle END,
                 updated_at = datetime('now')
             WHERE dispatch_id = ? AND state IN ('ready', 'stop_unknown')`
          )
          .run(params.settleActiveAttachmentTo, clearFlag, params.dispatchId)
      } else {
        this.db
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
        this.getWorkerTerminalResourceByOwner(params.dispatchId) ||
        this.getWorkerTerminalResourceFormerlyOwnedBy(params.dispatchId) ||
        !params.processIncarnation ||
        attachment.process_incarnation !== params.processIncarnation
      ) {
        this.db.exec('COMMIT')
        return { disposition: 'retained', resource: null }
      }
      markAttachmentReleased(true)
      this.db.exec('COMMIT')
      return { disposition: 'released', resource: null }
    }
    const resource = this.getWorkerTerminalResource(params.resourceId)
    if (!resource) {
      this.db.exec('COMMIT')
      return { disposition: 'retained', resource: null }
    }
    if (resource.release_state === 'released') {
      markAttachmentReleased(false)
      this.db.exec('COMMIT')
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
          readWorkerTerminalReleaseAttempt(this, resource.id) === expected.releaseAttempt))
    const archive = this.db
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
      this.db.exec('COMMIT')
      return { disposition: 'retained', resource }
    }
    const output = !archive && params.output ? params.output(resource) : null
    if (output) {
      this.storeWorkerTerminalArchive({
        dispatchId: resource.owner_dispatch_id,
        resourceId: resource.id,
        kind: output.kind,
        content: output.content
      })
    }
    const updated = this.db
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
      this.db.exec('COMMIT')
      return {
        disposition: 'retained',
        resource: this.getWorkerTerminalResource(resource.id) ?? resource
      }
    }
    markAttachmentReleased(false)
    this.db.exec('COMMIT')
    return {
      disposition: 'released',
      resource: this.getWorkerTerminalResource(resource.id) ?? resource
    }
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

export type RemoteDispatchAttachmentReleaseMethods = {
  requestRemoteAttachmentTerminalRelease: typeof requestRemoteAttachmentTerminalRelease
  settleDeadRemoteAttachmentTerminalRelease: typeof settleDeadRemoteAttachmentTerminalRelease
}

export function attachRemoteDispatchAttachmentRelease(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    requestRemoteAttachmentTerminalRelease,
    settleDeadRemoteAttachmentTerminalRelease
  })
}
