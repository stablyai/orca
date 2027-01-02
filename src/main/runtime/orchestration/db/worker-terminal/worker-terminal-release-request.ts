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
import { assertWorkerFollowUpUnclaimed } from '../dispatch-context/worker-follow-up-lineage'
import {
  refuseClaimedWorkerTerminal,
  type WorkerTerminalClaimRuntime
} from '../worker-dispatch/worker-terminal-claim'
import { refuseUnsettledWorkerTerminalRelease } from './worker-terminal-transfer'

export type WorkerTerminalReleaseOptions = {
  structuredSessionClosed?: boolean
  leftoverShell?: {
    followUpOf: string
    observed: WorkerTerminalResourceRow
    handle: string
    runtime: WorkerTerminalClaimRuntime
  }
}

export function requestWorkerTerminalRelease(
  db: OrchestrationDb,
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
  db.db.exec('BEGIN IMMEDIATE')
  try {
    const leftover = options?.leftoverShell
    if (leftover) {
      assertWorkerFollowUpUnclaimed(db, leftover.followUpOf)
    }
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)
    const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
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
      db.db.exec('COMMIT')
      return { disposition: 'retained', resource: null, reason: 'no_owned_resource' }
    }
    if (!WORKER_SETTLED_STATES.includes(worker.state)) {
      // Release is post-completion cleanup; uncertain workers must not be closed before coordinator review.
      throw new OrchestrationError(
        'dispatch_inactive',
        `Dispatch ${dispatchId} is ${worker.state}; only a settled worker can release. Use worker-stop to cancel an active worker.`
      )
    }
    const custody = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId, {
      includeReleaseAttempt: true
    })
    if (leftover) {
      const { observed, handle, runtime, followUpOf } = leftover
      if (
        !custody ||
        custody.id !== observed.id ||
        custody.ownership_state !== 'owned' ||
        custody.terminal_handle !== observed.terminal_handle ||
        custody.pane_key !== observed.pane_key ||
        custody.process_incarnation !== observed.process_incarnation ||
        custody.host_scope !== observed.host_scope ||
        custody.endpoint_id !== observed.endpoint_id ||
        custody.endpoint_incarnation !== observed.endpoint_incarnation
      ) {
        throw new OrchestrationError(
          'worker_identity_changed',
          `Terminal ${handle} changed while checking Dispatch ${dispatchId}'s worker. No effects were applied.`,
          { effectsApplied: false }
        )
      }
      refuseUnsettledWorkerTerminalRelease(custody)
      refuseClaimedWorkerTerminal(db, handle, runtime, followUpOf, custody.pane_key ?? undefined)
    }
    if (!custody) {
      const transferred = db.workerTerminals.getWorkerTerminalResourceFormerlyOwnedBy(dispatchId)
      if (transferred || worker.stage === 'released') {
        db.db.exec('COMMIT')
        return transferred
          ? { disposition: 'retained', resource: transferred, reason: 'ownership_transferred' }
          : { disposition: 'already_released', resource: null }
      }
      if (!canReleaseWorkerWithoutOwnedTerminal(dispatch, worker, options)) {
        db.db.exec('COMMIT')
        return { disposition: 'retained', resource: null, reason: 'no_owned_resource' }
      }
      db.db
        .prepare(
          `UPDATE worker_dispatches
           SET stage = 'released', agent_terminal_handle = NULL, updated_at = datetime('now')
           WHERE dispatch_id = ? AND state = ? AND stage <> 'released'`
        )
        .run(dispatchId, worker.state)
      db.db.exec('COMMIT')
      return { disposition: 'released', resource: null }
    }
    const { releaseAttempt, ...resource } = custody
    const decision = decideWorkerTerminalRelease(resource)
    if (decision.action === 'already_released') {
      db.db.exec('COMMIT')
      return { disposition: 'already_released', resource }
    }
    if (worker.state === 'stopped' || worker.state === 'abandoned') {
      db.db.exec('COMMIT')
      return {
        disposition: 'retained',
        resource,
        reason: 'identity_unproven',
        attempt: releaseAttempt
      }
    }
    if (decision.action === 'retained') {
      db.db.exec('COMMIT')
      return { disposition: 'retained', resource, reason: decision.reason, attempt: releaseAttempt }
    }
    if (resource.release_state === 'retained' && resource.retained_reason === 'user_requested') {
      db.db.prepare('DELETE FROM worker_terminal_archives WHERE dispatch_id = ?').run(dispatchId)
    }
    db.db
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
    db.db.exec('COMMIT')
    return {
      disposition: 'requested',
      resource: db.workerTerminals.getWorkerTerminalResource(resource.id)!
    }
  } catch (error) {
    db.db.exec('ROLLBACK')
    throw error
  }
}
