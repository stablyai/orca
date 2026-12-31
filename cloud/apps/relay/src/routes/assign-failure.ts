import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import type { Context } from 'hono'
import { RelayAssignmentRowBusyError } from '../assignment/assignment-locks.js'
import { ReservePaceError } from '../assignment/reserve-placement/reserve-assignment.js'
import { isRelayDatabaseTransientError } from '../database/relay-database-transient-error.js'
import type { AssignmentAdmissionLane } from '../observability/relay-runtime-observer.js'
import { logAssignmentRejection } from './assignment-rejection-log.js'
import {
  ASSIGNMENT_ROW_BUSY_RETRY_AFTER_SECONDS,
  assignmentUnavailableCause,
  homeCellRejectionDetail,
  isRelayAssignmentUnavailableError
} from './assignment-unavailability.js'
import { operationError } from './operation-error.js'
import type { RelayAppOperations } from './relay-app-operations.js'

// Answers the retryable failures of an admitted ask; anything else is rethrown.
export function rejectFailedAssignment(
  context: Context,
  operations: Pick<RelayAppOperations, 'recordAssignmentUnavailable' | 'recordRegionSelection'>,
  error: unknown,
  ask: {
    lane: AssignmentAdmissionLane
    hinted: boolean
    relayHostId: string
    targetRegion: RelayRegion
    rejectInLane: (context: Context, lane: AssignmentAdmissionLane) => Response
  }
): Response {
  const { lane, hinted, relayHostId, targetRegion } = ask
  if (error instanceof ReservePaceError) {
    operations.recordRegionSelection?.({ targetRegion, fallback: false })
    operations.recordAssignmentUnavailable?.(
      error.drained ? 'reserve-paced-drained' : 'reserve-paced'
    )
    context.header('Retry-After', String(error.retryAfterSeconds))
    return context.json({ error: 'assignment_temporarily_unavailable' }, 503)
  }
  if (error instanceof RelayAssignmentRowBusyError) {
    logAssignmentRejection({
      route: 'assign',
      lane,
      hinted,
      relayHostId,
      reason: operationError(error)
    })
    // The host's own release is settling; its next dial finds the row free.
    context.header('Retry-After', String(ASSIGNMENT_ROW_BUSY_RETRY_AFTER_SECONDS))
    operations.recordAssignmentUnavailable?.('relay_assignment_row_busy')
    return context.json({ error: 'assignment_row_busy' }, 503)
  }
  if (isRelayAssignmentUnavailableError(error) || isRelayDatabaseTransientError(error)) {
    logAssignmentRejection({
      route: 'assign',
      lane,
      hinted,
      relayHostId,
      reason: operationError(error),
      ...homeCellRejectionDetail(error)
    })
  }
  const unavailable = assignmentUnavailableCause(error)
  if (unavailable) {
    if (lane === 'placement') {
      operations.recordRegionSelection?.({ targetRegion, fallback: false })
    }
    operations.recordAssignmentUnavailable?.(unavailable)
    return context.json({ error: operationError(error) }, 503)
  }
  if (isRelayDatabaseTransientError(error)) {
    operations.recordAssignmentUnavailable?.('database')
    return ask.rejectInLane(context, lane)
  }
  throw error
}
