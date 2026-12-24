import { AssignmentRequestSchema } from '@orca-cloud/relay-contract/director-messages'
import type { RegionCorrectionResponse } from '@orca-cloud/relay-contract/region-correction'
import { RELAY_DEFAULT_REGION } from '@orca-cloud/relay-contract/relay-regions'
import type { Hono, Context } from 'hono'
import { SignJWT } from 'jose'
import {
  RelayAssignmentRowBusyError,
  type AssignedRelayAssignment,
  type AssignOptions,
  type RelayAssignment,
  type ResolvedRelayAssignment
} from '../assignment/assignment-store.js'
import { ASSIGNMENT_LEASE_AUDIENCE, assignmentLeaseKeyId } from '../assignment/assignment-lease.js'
import {
  ReservePaceError,
  type ReservePlan
} from '../assignment/reserve-placement/reserve-assignment.js'
import type { RelayConfig } from '../config.js'
import { isRelayDatabaseTransientError } from '../database/database.js'
import { postgresErrorCodeCategory } from '../database/postgres-query-failure.js'
import {
  EDGE_CELL_ID,
  EDGE_MOVE_BUSY_RETRY_AFTER_SECONDS,
  EdgeMoveDeferredError,
  EdgeMoveBusyError,
  classifyEdgeAssignmentFailure,
  inEdgeCohort,
  mayBeOnEdge,
  mapEpochFloor
} from '../edge-relay.js'
import { RelayDrainReturnAdmission } from '../assignment/public-admission/drain-return-admission.js'
import type { AssignmentAdmissionRejection } from '../assignment/public-admission/public-assignment-admission.js'
import { relayHostLogDigest } from '../observability/relay-host-log-digest.js'
import type {
  AssignmentAdmissionLane,
  AssignmentUnavailableCause,
  EdgeAssignmentDirection
} from '../observability/relay-observability.js'
import { readBearer, type RelayTokenClaims } from '../authentication/relay-token-verifier.js'
import { logAssignmentRejection } from './assignment-rejection-log.js'
import {
  ASSIGNMENT_ROW_BUSY_RETRY_AFTER_SECONDS,
  assignmentUnavailableCause,
  isRelayAssignmentUnavailableError,
  homeCellRejectionDetail
} from './assignment-unavailability.js'
import { operationError } from './operation-error.js'
import type { PublicAssignmentLane } from './public-assignment-lane.js'
import type { RelayAppEnv, RelayAppOperations } from './relay-app-operations.js'
import { createStickyAssignmentLane } from './sticky-assignment-lane.js'

const RESERVE_RETRY_CAUSE = {
  'map-incomplete': 'reserve-map-incomplete',
  database: 'reserve-database',
  paced: 'reserve-paced',
  'paced-drained': 'reserve-paced-drained'
} as const satisfies Record<(ReservePlan & { kind: 'retry' })['reason'], AssignmentUnavailableCause>

export function registerAssignRoute(
  app: Hono<RelayAppEnv>,
  config: RelayConfig,
  operations: Pick<
    RelayAppOperations,
    | 'assignments'
    | 'reservePlacement'
    | 'edgeAssignments'
    | 'recordAssignmentAdmission'
    | 'recordAssignmentRejectionReason'
    | 'recordDrainReturnRetryAfter'
    | 'recordAdmissionServiceMs'
    | 'recordAssignmentUnavailable'
    | 'recordRegionRequest'
    | 'shadowSeats'
    | 'recordRegionSelection'
  >,
  verifyRelayToken: (token: string) => Promise<RelayTokenClaims | null>,
  {
    drainReturnConcurrency,
    publicAssignmentAdmission,
    compareShadowSeats,
    rejectPublicAssignment,
    logAdmissionRejection
  }: PublicAssignmentLane
): void {
  const assignmentLeaseKid = assignmentLeaseKeyId(config.assignmentSigningKey)
  const { stickyAssignmentAdmission, rejectStickyAssignment, timeStickySlot } =
    createStickyAssignmentLane(config, operations)
  // Classified server-side from the host's own assignment row, never from a
  // client claim: only a host whose home is roll-isolated reaches this lane.
  const drainReturnAdmission = new RelayDrainReturnAdmission(publicAssignmentAdmission, {
    maxConcurrent: Math.max(1, drainReturnConcurrency),
    maxRetryAfterSeconds: config.drainReturnMaxRetryAfterSeconds ?? 300,
    onServiceMs: (durationMs) => operations.recordAdmissionServiceMs?.('drain-return', durationMs)
  })
  const deferDrainReturn = (context: Context, retryAfterSeconds: number): Response => {
    context.header('Retry-After', String(retryAfterSeconds))
    return context.json({ error: 'assignments_temporarily_unavailable' }, 503)
  }
  app.post('/v1/assign', async (context) => {
    if (config.role === 'cell') return context.json({ error: 'director_only' }, 404)
    if (!config.publicAssignmentsEnabled) {
      operations.recordAssignmentUnavailable?.('disabled')
      return rejectPublicAssignment(context)
    }
    const bearer = readBearer(context.req.header('authorization'))
    if (!bearer) return context.json({ error: 'invalid_token' }, 401)
    const claims = await verifyRelayToken(bearer)
    if (!claims) return context.json({ error: 'invalid_token' }, 401)
    if (Number(context.req.header('content-length') ?? 0) > 4 * 1024) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AssignmentRequestSchema.safeParse(await context.req.json().catch(() => null))
    if (!body.success) return context.json({ error: 'invalid_request' }, 400)
    if (body.data.relayHostId !== claims.relayHostId) {
      return context.json({ error: 'host_identity_mismatch' }, 403)
    }
    const identity = { userId: claims.sub, relayHostId: claims.relayHostId }
    const requestedRegion =
      body.data.regionCorrection?.action === 'report' ? undefined : body.data.preferredRegion
    const targetRegion =
      config.regionalPlacementEnabled !== false && requestedRegion
        ? requestedRegion
        : RELAY_DEFAULT_REGION
    operations.recordRegionRequest?.(requestedRegion)
    // Only an answer this call minted can be a fallback: a kept assignment was placed earlier.
    const recordSelection = (assignment: RelayAssignment, placed: boolean) =>
      operations.recordRegionSelection?.({
        targetRegion,
        selectedRegion: assignment.region,
        fallback: placed && assignment.region !== targetRegion
      })
    // Set when this ask took the host's data back from the relay edge: the first answer elsewhere
    // fences the edge (its phones then get WRONG_CELL).
    let leftEdge = false
    const signAssignment = async (assignment: RelayAssignment) => {
      if (leftEdge && assignment.cellId !== EDGE_CELL_ID) {
        leftEdge = false
        await operations.edgeAssignments?.fenceAway(identity, assignment.cellId, assignment.assignmentEpoch)
      }
      return await signLease(assignment)
    }
    const signLease = async (assignment: RelayAssignment) =>
      await new SignJWT({
        purpose: 'cell-assignment',
        cellId: assignment.cellId,
        cellUrl: assignment.cellUrl,
        assignmentEpoch: assignment.assignmentEpoch,
        relayHostId: claims.relayHostId
      })
        .setProtectedHeader({ alg: 'HS256', kid: assignmentLeaseKid })
        .setIssuer(config.publicUrl)
        .setAudience(ASSIGNMENT_LEASE_AUDIENCE)
        .setSubject(claims.sub)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(config.assignmentSigningKey)
    // Relay edge: a host in the cohort is moved (or kept) there before any other lane, since the
    // sticky and reserve lanes would read the edge row as not live and re-place the host.
    const edge = operations.edgeAssignments
    const toEdge =
      edge?.ready === true &&
      body.data.regionCorrection?.action !== 'report' &&
      inEdgeCohort(edge.config, claims.relayHostId, requestedRegion, claims.sub)
    const rejectEdgeAssignment = (
      direction: EdgeAssignmentDirection,
      error: unknown
    ): Response => {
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
          hinted: Boolean(body.data.reconnect)
        })
      )
      logAssignmentRejection({
        route: 'assign',
        lane: 'none',
        hinted: Boolean(body.data.reconnect),
        relayHostId: claims.relayHostId,
        reason: operationError(error),
        cause: metricCause
      })
      context.header('Retry-After', String(EDGE_MOVE_BUSY_RETRY_AFTER_SECONDS))
      return context.json({ error: 'assignment_temporarily_unavailable' }, 503)
    }
    if (edge?.pushes && !toEdge && mayBeOnEdge(edge.config, claims.relayHostId, claims.sub)) {
      // Any lane below may re-place a host whose row is on the edge; its devices come back first.
      // Hosts that were never in a cohort skip this row read (most asks; the pool is small).
      try {
        leftEdge = await edge.leaveEdge(identity)
      } catch (error) {
        if (!(error instanceof EdgeMoveBusyError) && !isRelayDatabaseTransientError(error)) {
          throw error
        }
        return rejectEdgeAssignment('leave', error)
      }
    }
    if (edge && toEdge) {
      let moved: RelayAssignment | null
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
          // path below keeps the host where it is, and a later ask moves it. Never a 503 loop.
          console.warn(JSON.stringify({ event: 'orca_relay_edge_move_deferred', reason: error.message }))
          moved = null
        } else {
          if (!(error instanceof EdgeMoveBusyError) && !isRelayDatabaseTransientError(error)) {
            throw error
          }
          return rejectEdgeAssignment('enter', error)
        }
      }
      if (moved) {
        // Any later re-placement off the edge (rollback) mints above the edge epoch.
        operations.reservePlacement?.raiseEpochFloor(identity, moved.assignmentEpoch)
        return context.json({
          v: 1,
          cellUrl: moved.cellUrl,
          assignmentEpoch: moved.assignmentEpoch,
          lease: await signAssignment(moved)
        })
      }
    }
    // Reserve placement: switched-on cells answer from the map; anything else keeps today's path below.
    let step5: Pick<AssignOptions, 'epochFloor' | 'placeFresh' | 'regionReserve' | 'reserveSpill'> = {}
    if (operations.reservePlacement && body.data.regionCorrection?.action !== 'report') {
      let plan: ReservePlan
      try {
        plan = await operations.reservePlacement.plan(identity, {
          reconnect: Boolean(body.data.reconnect),
          region: targetRegion,
          regionCorrection: body.data.regionCorrection !== undefined,
          preferred: config.regionalPlacementEnabled !== false && requestedRegion !== undefined
        })
      } catch (error) {
        if (!(error instanceof ReservePaceError)) throw error
        plan = {
          kind: 'retry',
          retryAfterSeconds: error.retryAfterSeconds,
          reason: error.drained ? 'paced-drained' : 'paced'
        }
      }
      if (plan.kind === 'answer') {
        operations.recordAssignmentAdmission?.(plan.lane === 'sticky' ? 'sticky' : 'placement')
        recordSelection(plan.assignment, plan.lane !== 'sticky')
        return context.json({
          v: 1,
          cellUrl: plan.assignment.cellUrl,
          assignmentEpoch: plan.assignment.assignmentEpoch,
          lease: await signAssignment(plan.assignment)
        })
      }
      if (plan.kind === 'retry') {
        operations.recordRegionSelection?.({ targetRegion, fallback: false })
        operations.recordAssignmentUnavailable?.(RESERVE_RETRY_CAUSE[plan.reason])
        context.header('Retry-After', String(plan.retryAfterSeconds))
        return context.json({ error: 'assignment_temporarily_unavailable' }, 503)
      }
      step5 = {
        epochFloor: plan.epochFloor,
        placeFresh: plan.placeFresh,
        regionReserve: plan.regionReserve,
        reserveSpill: plan.reserveSpill
      }
    }
    let admission: { release(): void } | null = null
    let lane: AssignmentAdmissionLane = 'placement'
    // Charges the sticky slot's SQL to its request; any other lane runs work as is.
    let measureHeld = <T>(work: () => Promise<T>): Promise<T> => work()
    if (body.data.reconnect) {
      let rejection: AssignmentAdmissionRejection | undefined
      const queuedAt = performance.now()
      const stickySlot = await stickyAssignmentAdmission.acquire(claims.relayHostId, (reason) => {
        rejection = reason
      })
      if (!stickySlot) {
        operations.recordAssignmentAdmission?.('sticky-rejected')
        operations.recordAssignmentUnavailable?.('sticky-lane')
        logAdmissionRejection({
          route: 'assign',
          lane: 'sticky',
          hinted: true,
          relayHostId: claims.relayHostId,
          reason: rejection
        })
        return rejectStickyAssignment(context)
      }
      const fastLane = timeStickySlot(stickySlot, performance.now() - queuedAt)
      let verified: ResolvedRelayAssignment | null = null
      try {
        verified = await fastLane.measure(() =>
          operations.assignments.resolve(identity, { classifyHomeRollIsolation: true })
        )
      } catch (error) {
        fastLane.release()
        operations.recordAssignmentAdmission?.('sticky-rejected')
        if (isRelayDatabaseTransientError(error)) {
          logAssignmentRejection({
            route: 'assign-verify',
            lane: 'none',
            hinted: true,
            relayHostId: claims.relayHostId,
            reason: operationError(error)
          })
          operations.recordAssignmentUnavailable?.('sticky-verify-database')
          return rejectStickyAssignment(context)
        }
        throw error
      }
      compareShadowSeats('sticky-verify', identity, verified)
      if (verified?.homeCellRollIsolated && drainReturnConcurrency > 0) {
        // The sticky slot covered only the verification read; the re-placement
        // that follows is the drain lane's work, not the sticky lane's.
        fastLane.release()
        lane = 'drain-return'
        const drainReturn = await drainReturnAdmission.acquire(claims.relayHostId)
        if (drainReturn.kind === 'deferred') {
          operations.recordAssignmentAdmission?.('drain-return-deferred')
          operations.recordAssignmentRejectionReason?.('drain-return', drainReturn.reason)
          operations.recordDrainReturnRetryAfter?.(drainReturn.retryAfterSeconds)
          operations.recordAssignmentUnavailable?.('drain-return-deferred')
          logAdmissionRejection({
            route: 'assign',
            lane,
            hinted: true,
            relayHostId: claims.relayHostId,
            reason: drainReturn.reason,
            retryAfterSeconds: drainReturn.retryAfterSeconds
          })
          return deferDrainReturn(context, drainReturn.retryAfterSeconds)
        }
        admission = drainReturn.lease
        operations.recordAssignmentAdmission?.('drain-return')
      } else if (verified) {
        lane = 'sticky'
        admission = fastLane
        measureHeld = fastLane.measure
        operations.recordAssignmentAdmission?.('sticky')
      } else {
        // An unverified hint joins the placement lane with today's semantics.
        fastLane.release()
      }
    }
    if (!admission) {
      let rejection: AssignmentAdmissionRejection | undefined
      admission = await publicAssignmentAdmission.acquire(claims.relayHostId, (reason) => {
        rejection = reason
      })
      operations.recordAssignmentAdmission?.(admission ? 'placement' : 'placement-rejected')
      if (!admission) {
        logAdmissionRejection({
          route: 'assign',
          lane: 'placement',
          hinted: Boolean(body.data.reconnect),
          relayHostId: claims.relayHostId,
          reason: rejection
        })
        operations.recordAssignmentUnavailable?.('placement-lane')
        return rejectPublicAssignment(context)
      }
    }
    let assignment: AssignedRelayAssignment
    let regionCorrection: RegionCorrectionResponse | undefined
    try {
      if (body.data.regionCorrection?.action === 'report') {
        const current = await measureHeld(() => operations.assignments.resolve(identity))
        if (!current) return context.json({ error: 'assignment_not_found' }, 409)
        assignment = current
      } else {
        // The host asked: it may leave a reserve cell the director proves dead.
        assignment = await measureHeld(() =>
          operations.assignments.assign(
            identity,
            requestedRegion,
            requestedRegion ? targetRegion : undefined,
            undefined,
            { ...step5, hostRequested: true }
          )
        )
      }
      if (body.data.regionCorrection) {
        try {
          const correction = body.data.regionCorrection
          const epoch = assignment.assignmentEpoch
          regionCorrection = await measureHeld(() =>
            operations.assignments.exchangeRegionCorrection(identity, correction, epoch)
          )
        } catch (error) {
          if (body.data.regionCorrection.action === 'report') throw error
          // Optional measurement setup must not discard an otherwise valid placement.
          console.warn(JSON.stringify({ event: 'orca_relay_region_window_unavailable' }))
        }
      }
    } catch (error) {
      if (error instanceof ReservePaceError) {
        operations.recordRegionSelection?.({ targetRegion, fallback: false })
        operations.recordAssignmentUnavailable?.(error.drained ? 'reserve-paced-drained' : 'reserve-paced')
        context.header('Retry-After', String(error.retryAfterSeconds))
        return context.json({ error: 'assignment_temporarily_unavailable' }, 503)
      }
      if (error instanceof RelayAssignmentRowBusyError) {
        logAssignmentRejection({
          route: 'assign',
          lane,
          hinted: Boolean(body.data.reconnect),
          relayHostId: claims.relayHostId,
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
          hinted: Boolean(body.data.reconnect),
          relayHostId: claims.relayHostId,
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
        return lane === 'placement'
          ? rejectPublicAssignment(context)
          : rejectStickyAssignment(context)
      }
      throw error
    } finally {
      admission.release()
    }
    recordSelection(assignment, assignment.placed === true)
    // Reconnect grant logs locate hosts; placement-lane grants prove where failed sticky verifications eventually landed.
    if (body.data.reconnect) {
      console.warn(
        `[orca-relay] assignment granted lane=${lane} hinted=true` +
          ` host=${relayHostLogDigest(claims.relayHostId)} cell=${assignment.cellId}`
      )
    }
    const lease = await signAssignment(assignment)
    return context.json({
      v: 1,
      cellUrl: assignment.cellUrl,
      assignmentEpoch: assignment.assignmentEpoch,
      lease,
      ...(regionCorrection ? { regionCorrection } : {})
    })
  })
}
