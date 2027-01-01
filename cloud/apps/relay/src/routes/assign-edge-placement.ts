import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import type { Context } from 'hono'
import type { RelayAssignment } from '../assignment/assignment-types.js'
import { isRelayDatabaseTransientError } from '../database/relay-database-transient-error.js'
import { postgresErrorCodeCategory } from '../database/postgres-query-failure.js'
import {
  EDGE_MOVE_BUSY_RETRY_AFTER_SECONDS,
  EdgeMoveBusyError,
  EdgeMoveDeferredError,
  EdgeOwnerConflictError,
  classifyEdgeAssignmentFailure,
  inEdgeCohort,
  mapEpochFloor,
  mayBeOnEdge
} from '../edge-relay.js'
import type {
  AssignmentUnavailableCause,
  EdgeAssignmentDirection
} from '../observability/relay-runtime-observer.js'
import { logAssignmentRejection } from './assignment-rejection-log.js'
import { operationError } from './operation-error.js'
import type { RelayAppOperations } from './relay-app-operations.js'

type EdgeAsk = {
  identity: { userId: string; relayHostId: string }
  requestedRegion: RelayRegion | undefined
  reportsRegion: boolean
  hinted: boolean
}

type EdgePlacement =
  | { kind: 'rejected'; response: Response }
  | { kind: 'moved'; assignment: RelayAssignment }
  | { kind: 'elsewhere'; leftEdge: boolean }

type EdgeOperations = Pick<
  RelayAppOperations,
  'edgeAssignments' | 'reservePlacement' | 'shadowSeats' | 'recordAssignmentUnavailable'
>

// Relay edge: a host in the cohort is moved (or kept) there before any other lane, since the
// sticky and reserve lanes would read the edge row as not live and re-place the host.
export async function placeOnEdge(
  context: Context,
  operations: EdgeOperations,
  ask: EdgeAsk
): Promise<EdgePlacement> {
  const { identity, requestedRegion } = ask
  const edge = operations.edgeAssignments
  const toEdge =
    edge?.ready === true &&
    !ask.reportsRegion &&
    inEdgeCohort(edge.config, identity.relayHostId, requestedRegion, identity.userId)
  if (edge?.pushes && !toEdge && mayBeOnEdge(edge.config, identity.relayHostId, identity.userId)) {
    // Any later lane may re-place a host whose row is on the edge; its devices come back first.
    // Hosts that were never in a cohort skip this row read (most asks; the pool is small).
    try {
      return { kind: 'elsewhere', leftEdge: await edge.leaveEdge(identity) }
    } catch (error) {
      return rejectEdgeAssignment(context, operations, ask, 'leave', error)
    }
  }
  if (edge && toEdge) {
    let moved: RelayAssignment
    try {
      moved = await edge.moveToEdge(
        identity,
        Math.max(
          mapEpochFloor(operations.shadowSeats, identity, Date.now()),
          operations.reservePlacement?.rowEpochFloor(identity) ?? 0
        ),
        requestedRegion
      )
    } catch (error) {
      if (error instanceof EdgeMoveDeferredError) {
        // Nothing moved (old-cell units still held, or the edge did not take the push): today's
        // lanes keep the host where it is, and a later ask moves it. Never a 503 loop.
        console.warn(
          JSON.stringify({ event: 'orca_relay_edge_move_deferred', reason: error.message })
        )
        return { kind: 'elsewhere', leftEdge: false }
      }
      if (error instanceof EdgeOwnerConflictError) {
        console.warn(JSON.stringify({ event: 'orca_relay_edge_owner_conflict' }))
        return {
          kind: 'rejected',
          response: context.json({ error: 'host_owner_conflict' }, 403)
        }
      }
      return rejectEdgeAssignment(context, operations, ask, 'enter', error)
    }
    // Any later re-placement off the edge (rollback) mints above the edge epoch.
    operations.reservePlacement?.raiseEpochFloor(identity, moved.assignmentEpoch)
    return { kind: 'moved', assignment: moved }
  }
  return { kind: 'elsewhere', leftEdge: false }
}

function rejectEdgeAssignment(
  context: Context,
  operations: EdgeOperations,
  { identity, hinted }: EdgeAsk,
  direction: EdgeAssignmentDirection,
  error: unknown
): EdgePlacement {
  if (!(error instanceof EdgeMoveBusyError) && !isRelayDatabaseTransientError(error)) {
    throw error
  }
  const cause = classifyEdgeAssignmentFailure(error)
  const metricCause: AssignmentUnavailableCause = `edge-${direction}-${cause}`
  operations.recordAssignmentUnavailable?.(metricCause)
  console.warn(
    JSON.stringify({
      event: 'orca_relay_edge_assignment_rejected',
      direction,
      cause,
      ...(error instanceof EdgeMoveBusyError ? { busyDetail: error.detail } : {}),
      code: postgresErrorCodeCategory(error),
      hinted
    })
  )
  logAssignmentRejection({
    route: 'assign',
    lane: 'none',
    hinted,
    relayHostId: identity.relayHostId,
    reason: operationError(error),
    cause: metricCause
  })
  context.header('Retry-After', String(EDGE_MOVE_BUSY_RETRY_AFTER_SECONDS))
  return {
    kind: 'rejected',
    response: context.json({ error: 'assignment_temporarily_unavailable' }, 503)
  }
}
