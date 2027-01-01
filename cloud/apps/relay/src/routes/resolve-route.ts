import { ResolveRequestSchema } from '@orca-cloud/relay-contract/director-messages'
import { RELAY_PROTOCOL_LIMITS } from '@orca-cloud/relay-contract/protocol-limits'
import type { Hono } from 'hono'
import { RelayAssignmentRowBusyError } from '../assignment/assignment-locks.js'
import type { RelayConfig } from '../config.js'
import { isRelayDatabaseTransientError } from '../database/relay-database-transient-error.js'
import { mayBeOnEdge } from '../edge-relay.js'
import type { AssignmentAdmissionRejection } from '../assignment/public-admission/public-assignment-admission.js'
import { logAssignmentRejection } from './assignment-rejection-log.js'
import {
  ASSIGNMENT_ROW_BUSY_RETRY_AFTER_SECONDS,
  isRelayAssignmentUnavailableError,
  homeCellRejectionDetail
} from './assignment-unavailability.js'
import { operationError } from './operation-error.js'
import type { PublicAssignmentLane } from './public-assignment-lane.js'
import type { RelayAppEnv, RelayAppOperations } from './relay-app-operations.js'

export function registerResolveRoute(
  app: Hono<RelayAppEnv>,
  config: RelayConfig,
  operations: Pick<RelayAppOperations, 'store' | 'assignments' | 'edgeAssignments'>,
  {
    publicAssignmentAdmission,
    compareShadowSeats,
    rejectPublicAssignment,
    logAdmissionRejection
  }: PublicAssignmentLane
): void {
  app.post('/v1/resolve', async (context) => {
    if (config.role === 'cell') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!config.publicAssignmentsEnabled) {
      return rejectPublicAssignment(context)
    }
    if (
      Number(context.req.header('content-length') ?? 0) > RELAY_PROTOCOL_LIMITS.maxHttpBodyBytes
    ) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = ResolveRequestSchema.safeParse(await context.req.json().catch(() => null))
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    let rejection: AssignmentAdmissionRejection | undefined
    const admission = await publicAssignmentAdmission.acquireReserved(
      body.data.relayHostId,
      (reason) => {
        rejection = reason
      }
    )
    if (!admission) {
      logAdmissionRejection({
        route: 'resolve',
        lane: 'placement',
        hinted: false,
        relayHostId: body.data.relayHostId,
        reason: rejection
      })
      return rejectPublicAssignment(context)
    }
    try {
      const resolved = await operations.store.resolveResume(
        body.data.relayHostId,
        body.data.resumeToken
      )
      if (!resolved) {
        return context.json({ error: 'invalid_credential' }, 401)
      }
      const identity = {
        userId: resolved.userId,
        relayHostId: body.data.relayHostId
      }
      // A host on the relay edge: the liveness rule below would read its row as no answer.
      const edgeAssignments = operations.edgeAssignments
      const onEdge =
        edgeAssignments &&
        mayBeOnEdge(edgeAssignments.config, identity.relayHostId, identity.userId)
          ? await edgeAssignments.edgeAssignment(identity)
          : null
      if (onEdge) {
        return context.json({
          v: 1,
          cellUrl: onEdge.cellUrl,
          assignmentEpoch: onEdge.assignmentEpoch,
          leaseExpiresAt: onEdge.leaseExpiresAt
        })
      }
      // This also migrates credentials created by the staging-only combined service.
      const resolvedAssignment = await operations.assignments.resolve(identity)
      compareShadowSeats('resolve', identity, resolvedAssignment)
      const assignment = resolvedAssignment ?? (await operations.assignments.assign(identity))
      return context.json({
        v: 1,
        cellUrl: assignment.cellUrl,
        assignmentEpoch: assignment.assignmentEpoch,
        leaseExpiresAt: assignment.leaseExpiresAt
      })
    } catch (error) {
      if (isRelayAssignmentUnavailableError(error) || isRelayDatabaseTransientError(error)) {
        logAssignmentRejection({
          route: 'resolve',
          lane: 'none',
          hinted: false,
          relayHostId: body.data.relayHostId,
          reason: operationError(error),
          ...homeCellRejectionDetail(error)
        })
      }
      if (isRelayAssignmentUnavailableError(error)) {
        if (error instanceof RelayAssignmentRowBusyError) {
          context.header('Retry-After', String(ASSIGNMENT_ROW_BUSY_RETRY_AFTER_SECONDS))
        }
        return context.json({ error: operationError(error) }, 503)
      }
      if (isRelayDatabaseTransientError(error)) {
        return rejectPublicAssignment(context)
      }
      throw error
    } finally {
      admission.release()
    }
  })
}
