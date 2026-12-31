import type { Context } from 'hono'
import type { RelayConfig } from '../config.js'
import { RelayPublicAssignmentAdmission } from '../assignment/public-admission/public-assignment-admission.js'
import { runInStickySlot, StickySlotStatements } from '../database/sticky-slot-statements.js'
import type { RelayAppOperations } from './relay-app-operations.js'

export function createStickyAssignmentLane(
  config: RelayConfig,
  operations: Pick<
    RelayAppOperations,
    'recordAssignmentRejectionReason' | 'recordAdmissionServiceMs' | 'recordStickySlot'
  >
) {
  // Verify hinted reconnects against durable assignments in a separate bounded lane so placement backlogs cannot starve recovery.
  const stickyRetryAfterSeconds = config.publicStickyRetryAfterSeconds ?? 2
  const stickyAssignmentAdmission = new RelayPublicAssignmentAdmission({
    maxConcurrent: config.publicStickyConcurrency ?? 1,
    maxQueued: config.publicStickyQueueMax ?? 64,
    waitMs: config.publicStickyWaitMs ?? 2_000,
    minIntervalMs: stickyRetryAfterSeconds * 1_000,
    onRejected: (reason) => operations.recordAssignmentRejectionReason?.('sticky', reason)
  })
  const rejectStickyAssignment = (context: Context): Response => {
    context.header('Retry-After', String(stickyRetryAfterSeconds))
    return context.json({ error: 'assignments_temporarily_unavailable' }, 503)
  }
  // The slot's hold, not the request's latency: herd recovery is slots / this.
  const timeStickySlot = (
    lease: { release(): void },
    queueWaitMs: number
  ): { release(): void; measure<T>(work: () => Promise<T>): Promise<T> } => {
    const startedAt = performance.now()
    const statements = new StickySlotStatements()
    let released = false
    return {
      release: () => {
        if (released) {
          return
        }
        released = true
        try {
          operations.recordAdmissionServiceMs?.('sticky', performance.now() - startedAt)
          operations.recordStickySlot?.({ queueWaitMs, ...statements.close() })
        } finally {
          lease.release()
        }
      },
      measure: (work) => runInStickySlot(statements, work)
    }
  }
  return { stickyAssignmentAdmission, rejectStickyAssignment, timeStickySlot }
}
