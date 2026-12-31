import { RelayHomeCellUnavailableError } from '../assignment/placement/cell-liveness.js'
import type { AssignmentUnavailableCause } from '../observability/relay-runtime-observer.js'

// A release holds the row for about one lock timeout, so one second is enough.
export const ASSIGNMENT_ROW_BUSY_RETRY_AFTER_SECONDS = 1

// The home-cell reason is not capacity, but it is the same answer to the client:
// retry, the director cannot place you right now.
const RELAY_ASSIGNMENT_UNAVAILABLE_ERRORS = [
  'relay_capacity_exhausted',
  'relay_connection_headroom_exhausted',
  'relay_home_cell_unavailable',
  'relay_assignment_row_busy'
] as const satisfies readonly AssignmentUnavailableCause[]

export function assignmentUnavailableCause(
  error: unknown
): (typeof RELAY_ASSIGNMENT_UNAVAILABLE_ERRORS)[number] | undefined {
  if (!(error instanceof Error)) {
    return undefined
  }
  return RELAY_ASSIGNMENT_UNAVAILABLE_ERRORS.find((message) => message === error.message)
}

export function isRelayAssignmentUnavailableError(error: unknown): boolean {
  return assignmentUnavailableCause(error) !== undefined
}

export function homeCellRejectionDetail(
  error: unknown
): { cause: string; cell: string } | Record<string, never> {
  return error instanceof RelayHomeCellUnavailableError
    ? { cause: error.unavailableCause, cell: error.cellId }
    : {}
}
