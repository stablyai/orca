import {
  decideWorkerTerminalRelease,
  type WorkerTerminalResourceRow,
  type WorkerTerminalRetainedReason
} from './worker-terminal-ownership'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { toSqliteUtcTimestamp } from '../../db/utc-timestamp'

const SETTLED_AUTO_RELEASE_GRACE_MS = 2 * 60_000

/** Arms owned, never-armed terminals of failed or stopped workers without touching suspended pauses or retained rows. */
export function armUnarmedFailedOrStoppedWorkerAutoReleases(
  this: OrchestrationDb,
  nowMs = Date.now(),
  notify = true
): number {
  if (this.workerAutoReleaseEnabled?.() === false) {
    return 0
  }
  const { changes } = this.db
    .prepare(
      `UPDATE worker_terminal_resources
          SET auto_release_at = ?, auto_release_dispatch_id = owner_dispatch_id,
              updated_at = datetime('now')
        WHERE ownership_state = 'owned'
          AND release_state = 'not_requested'
          AND auto_release_dispatch_id IS NOT owner_dispatch_id
          AND (
            EXISTS (
              SELECT 1 FROM worker_dispatches w
               WHERE w.dispatch_id = worker_terminal_resources.owner_dispatch_id
                 AND w.state IN ('failed', 'stopped')
            )
            OR EXISTS (
              SELECT 1 FROM remote_dispatch_attachments a
               WHERE a.dispatch_id = worker_terminal_resources.owner_dispatch_id
                 AND a.state IN ('failed', 'stopped')
            )
          )
          AND NOT EXISTS (
            SELECT 1 FROM question_threads q
             WHERE q.dispatch_id = worker_terminal_resources.owner_dispatch_id
               AND q.status = 'pending'
          )
          AND NOT EXISTS (
            SELECT 1 FROM dispatch_contexts d
              JOIN decision_gates g ON g.task_id = d.task_id
             WHERE d.id = worker_terminal_resources.owner_dispatch_id
               AND g.status = 'pending'
          )`
    )
    .run(toSqliteUtcTimestamp(nowMs + SETTLED_AUTO_RELEASE_GRACE_MS))
  if (notify && changes > 0) {
    this.workerTerminalAutoReleaseListener?.()
  }
  return Number(changes)
}

/** Requests explicit terminal release for an already-settled failed/stopped worker while respecting foreign, reused, keep-open, and retained terminals. */
export function requestSettledWorkerTerminalRelease(
  this: OrchestrationDb,
  dispatchId: string
):
  | { disposition: 'requested'; resource: WorkerTerminalResourceRow }
  | { disposition: 'already_released'; resource: WorkerTerminalResourceRow }
  | {
      disposition: 'retained'
      resource: WorkerTerminalResourceRow
      reason: WorkerTerminalRetainedReason
    }
  | { disposition: 'none' } {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const worker = this.getWorkerDispatch(dispatchId)
    if (!worker || (worker.state !== 'failed' && worker.state !== 'stopped')) {
      this.db.exec('COMMIT')
      return { disposition: 'none' }
    }
    const resource = this.getWorkerTerminalResourceByOwner(dispatchId)
    if (!resource) {
      this.db.exec('COMMIT')
      return { disposition: 'none' }
    }
    const decision = decideWorkerTerminalRelease(resource)
    if (decision.action === 'already_released') {
      this.db.exec('COMMIT')
      return { disposition: 'already_released', resource }
    }
    if (decision.action === 'retained') {
      this.db.exec('COMMIT')
      return { disposition: 'retained', resource, reason: decision.reason }
    }
    if (resource.release_state === 'retained') {
      this.db.exec('COMMIT')
      return {
        disposition: 'retained',
        resource,
        reason: (resource.retained_reason as WorkerTerminalRetainedReason) ?? 'user_requested'
      }
    }
    const { changes } = this.db
      .prepare(
        `UPDATE worker_terminal_resources
            SET release_state = CASE
                  WHEN release_state = 'releasing' THEN 'releasing'
                  ELSE 'requested'
                END,
                retained_reason = NULL,
                auto_release_at = NULL,
                release_requested_at = COALESCE(release_requested_at, datetime('now')),
                release_error = NULL,
                updated_at = datetime('now')
          WHERE id = ? AND ownership_state = 'owned'
            AND release_state IN ('not_requested', 'requested', 'releasing', 'unknown')`
      )
      .run(resource.id)
    const updated = this.getWorkerTerminalResource(resource.id)
    this.db.exec('COMMIT')
    if (changes === 0 || !updated) {
      return { disposition: 'none' }
    }
    return { disposition: 'requested', resource: updated }
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

/** Preserves the failure reason while a resource remains release_pending (requested/releasing). */
export function recordWorkerTerminalReleasePendingReason(
  this: OrchestrationDb,
  resourceId: string,
  reason: string
): WorkerTerminalResourceRow | undefined {
  this.db
    .prepare(
      `UPDATE worker_terminal_resources
          SET release_error = ?, updated_at = datetime('now')
        WHERE id = ? AND ownership_state = 'owned'
          AND release_state IN ('requested', 'releasing')`
    )
    .run(reason, resourceId)
  return this.getWorkerTerminalResource(resourceId)
}
