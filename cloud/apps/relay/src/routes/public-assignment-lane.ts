import type { Context } from 'hono'
import type { RelayConfig } from '../config.js'
import { DRAIN_RETURN_MIN_RETRY_AFTER_SECONDS } from '../assignment/public-admission/drain-return-admission.js'
import { RelayPublicAssignmentAdmission } from '../assignment/public-admission/public-assignment-admission.js'
import { createAdmissionRejectionLog } from './assignment-rejection-log.js'
import type { RelayAppOperations } from './relay-app-operations.js'

export type PublicAssignmentLane = ReturnType<typeof createPublicAssignmentLane>

// Shared by assign and resolve, so both draw on one budget of placement permits.
export function createPublicAssignmentLane(
  config: RelayConfig,
  operations: Pick<RelayAppOperations, 'recordAssignmentRejectionReason' | 'compareShadowSeats'>
) {
  // Drain returns borrow placement permits and always leave placement one, so
  // placement + sticky still bounds the director's database pool.
  const drainReturnConcurrency = Math.min(
    config.drainReturnConcurrency ?? 1,
    config.publicAssignmentConcurrency - 1
  )
  const publicAssignmentAdmission = new RelayPublicAssignmentAdmission({
    maxConcurrent: config.publicAssignmentConcurrency,
    maxQueued: config.publicAssignmentQueueMax,
    waitMs: config.publicAssignmentWaitMs,
    maxReservedConcurrent: config.publicResolveConcurrency,
    reservedWaitMs: config.publicResolveWaitMs,
    maxDrainReturnConcurrent: drainReturnConcurrency,
    maxDrainReturnQueued: config.drainReturnQueueMax ?? 4,
    drainReturnWaitMs: config.drainReturnWaitMs ?? 3_000,
    drainReturnMinIntervalMs: DRAIN_RETURN_MIN_RETRY_AFTER_SECONDS * 1_000,
    minIntervalMs: config.publicAssignmentRetryAfterSeconds * 1_000,
    onRejected: (reason) => operations.recordAssignmentRejectionReason?.('placement', reason)
  })
  // Runs after the database answer and never changes or fails the response.
  const compareShadowSeats: NonNullable<RelayAppOperations['compareShadowSeats']> = (
    route,
    identity,
    answer
  ) => {
    try {
      operations.compareShadowSeats?.(route, identity, answer)
    } catch (error) {
      console.warn(
        JSON.stringify({
          event: 'orca_relay_shadow_compare_failed',
          route,
          reason: error instanceof Error ? error.message : 'unknown'
        })
      )
    }
  }
  const rejectPublicAssignment = (context: Context): Response => {
    context.header('Retry-After', String(config.publicAssignmentRetryAfterSeconds))
    return context.json({ error: 'assignments_temporarily_unavailable' }, 503)
  }
  return {
    drainReturnConcurrency,
    publicAssignmentAdmission,
    compareShadowSeats,
    rejectPublicAssignment,
    logAdmissionRejection: createAdmissionRejectionLog()
  }
}
