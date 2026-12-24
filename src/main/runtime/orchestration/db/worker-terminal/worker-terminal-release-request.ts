import {
  WORKER_SETTLED_STATES,
  WORKER_TERMINAL_RELEASABLE_ROW_SQL,
  decideWorkerTerminalRelease,
  type WorkerTerminalResourceRow,
  type WorkerTerminalRetainedReason
} from '../../terminal-authority/release/worker-terminal-ownership'
import { OrchestrationError } from '../../orchestration-error'
import { canReleaseWorkerWithoutOwnedTerminal } from '../../terminal-authority/release/terminal-less-worker-release'
import type { OrchestrationDb } from '../orchestration-db'
import { readWorkerTerminalReleaseAttempt } from './worker-terminal-release-attempt'

export function requestWorkerTerminalRelease(
  this: OrchestrationDb,
  dispatchId: string,
  options?: { structuredSessionClosed?: boolean }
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
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const dispatch = this.getDispatchContextById(dispatchId)
    const worker = this.getWorkerDispatch(dispatchId)
    if (!dispatch) {
      throw new OrchestrationError('dispatch_not_found', `Dispatch ${dispatchId} was not found.`)
    }
    if (!worker) {
      if (!['completed', 'failed', 'circuit_broken'].includes(dispatch.status)) {
        throw new OrchestrationError(
          'dispatch_inactive',
          `Dispatch ${dispatchId} is ${dispatch.status}; only a settled dispatch can release.`
        )
      }
      this.db.exec('COMMIT')
      return { disposition: 'retained', resource: null, reason: 'no_owned_resource' }
    }
    if (!WORKER_SETTLED_STATES.includes(worker.state)) {
      // Release is post-completion cleanup; uncertain workers must not be closed before coordinator review.
      throw new OrchestrationError(
        'dispatch_inactive',
        `Dispatch ${dispatchId} is ${worker.state}; only a settled worker can release. Use worker-stop to cancel an active worker.`
      )
    }
    const resource = this.getWorkerTerminalResourceByOwner(dispatchId)
    if (!resource) {
      const transferred = this.getWorkerTerminalResourceFormerlyOwnedBy(dispatchId)
      if (transferred || worker.stage === 'released') {
        this.db.exec('COMMIT')
        return transferred
          ? { disposition: 'retained', resource: transferred, reason: 'ownership_transferred' }
          : { disposition: 'already_released', resource: null }
      }
      if (!canReleaseWorkerWithoutOwnedTerminal(dispatch, worker, options)) {
        this.db.exec('COMMIT')
        return { disposition: 'retained', resource: null, reason: 'no_owned_resource' }
      }
      this.db
        .prepare(
          `UPDATE worker_dispatches
           SET stage = 'released', agent_terminal_handle = NULL, updated_at = datetime('now')
           WHERE dispatch_id = ? AND state = ? AND stage <> 'released'`
        )
        .run(dispatchId, worker.state)
      this.db.exec('COMMIT')
      return { disposition: 'released', resource: null }
    }
    const decision = decideWorkerTerminalRelease(resource)
    if (decision.action === 'already_released') {
      this.db.exec('COMMIT')
      return { disposition: 'already_released', resource }
    }
    if (worker.state === 'stopped' || worker.state === 'abandoned') {
      const attempt = readWorkerTerminalReleaseAttempt(this, resource.id)
      this.db.exec('COMMIT')
      return { disposition: 'retained', resource, reason: 'identity_unproven', attempt }
    }
    if (decision.action === 'retained') {
      const attempt = readWorkerTerminalReleaseAttempt(this, resource.id)
      this.db.exec('COMMIT')
      return { disposition: 'retained', resource, reason: decision.reason, attempt }
    }
    if (resource.release_state === 'retained' && resource.retained_reason === 'user_requested') {
      this.db.prepare('DELETE FROM worker_terminal_archives WHERE dispatch_id = ?').run(dispatchId)
    }
    this.db
      .prepare(
        `UPDATE worker_terminal_resources
         SET release_state = CASE
               WHEN release_state = 'releasing' THEN 'releasing'
               ELSE 'requested'
             END,
             retained_reason = NULL, auto_release_at = NULL,
             release_requested_at = COALESCE(release_requested_at, datetime('now')),
             release_error = NULL, updated_at = datetime('now')
         WHERE id = ? AND ${WORKER_TERMINAL_RELEASABLE_ROW_SQL}`
      )
      .run(resource.id)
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
