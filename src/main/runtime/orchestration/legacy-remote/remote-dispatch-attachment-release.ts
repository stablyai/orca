import { notifyCrewAfter } from '../crew/crew-mutation-notifications'
import { OrchestrationStore } from '../db/orchestration-store'
import {
  decideWorkerTerminalRelease,
  WORKER_SETTLED_STATES,
  WORKER_TERMINAL_RELEASABLE_ROW_SQL,
  type WorkerTerminalResourceRow,
  type WorkerTerminalRetainedReason
} from '../terminal-authority/release/worker-terminal-ownership'
import { canReleaseRemoteAttachmentWithoutOwnedTerminal } from '../terminal-authority/release/terminal-less-worker-release'
import { readWorkerTerminalReleaseAttempt } from '../db/worker-terminal/worker-terminal-release-attempt'
import {
  settleDeadRemoteAttachment,
  type DeadRemoteAttachmentRelease,
  type ProvenExitedRemoteAttachmentRelease
} from './dead-remote-attachment-release'
import { OrchestrationError } from '../orchestration-error'

export class RemoteAttachmentReleaseStore extends OrchestrationStore {
  requestRemoteAttachmentTerminalRelease(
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
    return notifyCrewAfter(
      this.orchestration,
      'requestRemoteAttachmentTerminalRelease',
      dispatchId,
      () => {
        this.db.exec('BEGIN IMMEDIATE')
        try {
          const attachment =
            this.orchestration.remoteAttachments.getRemoteDispatchAttachment(dispatchId)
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
          const resource =
            this.orchestration.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
          if (!resource) {
            const transferred =
              this.orchestration.workerTerminals.getWorkerTerminalResourceFormerlyOwnedBy(
                dispatchId
              )
            if (transferred) {
              this.db.exec('COMMIT')
              return {
                disposition: 'retained',
                resource: transferred,
                reason: 'ownership_transferred'
              }
            }
            if (attachment.stage === 'released') {
              this.db.exec('COMMIT')
              return { disposition: 'already_released', resource: null }
            }
            if (
              mode === 'recovery' ||
              !canReleaseRemoteAttachmentWithoutOwnedTerminal(attachment)
            ) {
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
            const attempt = readWorkerTerminalReleaseAttempt(this.orchestration, resource.id)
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
              reason:
                (resource.retained_reason as WorkerTerminalRetainedReason) ?? 'identity_unproven'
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
            resource: this.orchestration.workerTerminals.getWorkerTerminalResource(
              resource.id
            ) as WorkerTerminalResourceRow
          }
        } catch (error) {
          this.db.exec('ROLLBACK')
          throw error
        }
      }
    )
  }

  settleDeadRemoteAttachmentTerminalRelease(
    params: ProvenExitedRemoteAttachmentRelease
  ): DeadRemoteAttachmentRelease {
    return notifyCrewAfter(
      this.orchestration,
      'settleDeadRemoteAttachmentTerminalRelease',
      params,
      () => settleDeadRemoteAttachment(this.orchestration, params)
    )
  }
}
