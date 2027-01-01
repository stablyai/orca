import { AssignmentRequestSchema } from '@orca-cloud/relay-contract/director-messages'
import type { RegionCorrectionResponse } from '@orca-cloud/relay-contract/region-correction'
import { RELAY_DEFAULT_REGION } from '@orca-cloud/relay-contract/relay-regions'
import type { Hono } from 'hono'
import type {
  AssignedRelayAssignment,
  AssignOptions,
  RelayAssignment
} from '../assignment/assignment-types.js'
import {
  ReservePaceError,
  type ReservePlan
} from '../assignment/reserve-placement/reserve-assignment.js'
import { readBearer, type RelayTokenClaims } from '../authentication/relay-token-verifier.js'
import type { RelayConfig } from '../config.js'
import { EDGE_CELL_ID } from '../edge-relay.js'
import { relayHostLogDigest } from '../observability/relay-host-log-digest.js'
import type { AssignmentUnavailableCause } from '../observability/relay-runtime-observer.js'
import { createAssignAdmission } from './assign-admission.js'
import { placeOnEdge } from './assign-edge-placement.js'
import { rejectFailedAssignment } from './assign-failure.js'
import { createAssignmentLeaseSigner } from './assignment-lease-signer.js'
import type { PublicAssignmentLane } from './public-assignment-lane.js'
import type { RelayAppEnv, RelayAppOperations } from './relay-app-operations.js'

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
    | 'recordStickySlot'
  >,
  verifyRelayToken: (token: string) => Promise<RelayTokenClaims | null>,
  publicAssignmentLane: PublicAssignmentLane
): void {
  const assignAdmission = createAssignAdmission(config, operations, publicAssignmentLane)
  const signLease = createAssignmentLeaseSigner(config)
  app.post('/v1/assign', async (context) => {
    if (config.role === 'cell') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!config.publicAssignmentsEnabled) {
      operations.recordAssignmentUnavailable?.('disabled')
      return publicAssignmentLane.rejectPublicAssignment(context)
    }
    const bearer = readBearer(context.req.header('authorization'))
    if (!bearer) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    const claims = await verifyRelayToken(bearer)
    if (!claims) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (Number(context.req.header('content-length') ?? 0) > 4 * 1024) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AssignmentRequestSchema.safeParse(await context.req.json().catch(() => null))
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    if (body.data.relayHostId !== claims.relayHostId) {
      return context.json({ error: 'host_identity_mismatch' }, 403)
    }
    const hinted = Boolean(body.data.reconnect)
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
    const edgePlacement = await placeOnEdge(context, operations, {
      identity,
      requestedRegion,
      reportsRegion: body.data.regionCorrection?.action === 'report',
      hinted
    })
    if (edgePlacement.kind === 'rejected') {
      return edgePlacement.response
    }
    const signAssignment = async (assignment: RelayAssignment) => {
      // The first answer elsewhere fences the edge the host left (its phones then get WRONG_CELL).
      if (
        edgePlacement.kind === 'elsewhere' &&
        edgePlacement.leftEdge &&
        assignment.cellId !== EDGE_CELL_ID
      ) {
        await operations.edgeAssignments?.fenceAway(
          identity,
          assignment.cellId,
          assignment.assignmentEpoch
        )
      }
      return await signLease(identity, assignment)
    }
    if (edgePlacement.kind === 'moved') {
      return context.json({
        v: 1,
        cellUrl: edgePlacement.assignment.cellUrl,
        assignmentEpoch: edgePlacement.assignment.assignmentEpoch,
        lease: await signAssignment(edgePlacement.assignment)
      })
    }
    // Reserve placement: switched-on cells answer from the map; anything else keeps today's path below.
    let step5: Pick<AssignOptions, 'epochFloor' | 'placeFresh' | 'regionReserve' | 'reserveSpill'> =
      {}
    if (operations.reservePlacement && body.data.regionCorrection?.action !== 'report') {
      let plan: ReservePlan
      try {
        plan = await operations.reservePlacement.plan(identity, {
          reconnect: hinted,
          region: targetRegion,
          regionCorrection: body.data.regionCorrection !== undefined,
          preferred: config.regionalPlacementEnabled !== false && requestedRegion !== undefined
        })
      } catch (error) {
        if (!(error instanceof ReservePaceError)) {
          throw error
        }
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
    const admission = await assignAdmission.admit(context, identity, hinted)
    if (admission.kind === 'rejected') {
      return admission.response
    }
    const { lane, measureHeld } = admission
    let assignment: AssignedRelayAssignment
    let regionCorrection: RegionCorrectionResponse | undefined
    try {
      if (body.data.regionCorrection?.action === 'report') {
        const current = await measureHeld(() => operations.assignments.resolve(identity))
        if (!current) {
          return context.json({ error: 'assignment_not_found' }, 409)
        }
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
          if (body.data.regionCorrection.action === 'report') {
            throw error
          }
          // Optional measurement setup must not discard an otherwise valid placement.
          console.warn(JSON.stringify({ event: 'orca_relay_region_window_unavailable' }))
        }
      }
    } catch (error) {
      return rejectFailedAssignment(context, operations, error, {
        lane,
        hinted,
        relayHostId: claims.relayHostId,
        targetRegion,
        rejectInLane: assignAdmission.rejectInLane
      })
    } finally {
      admission.lease.release()
    }
    recordSelection(assignment, assignment.placed === true)
    // Reconnect grant logs locate hosts; placement-lane grants prove where failed sticky verifications eventually landed.
    if (hinted) {
      console.warn(
        `[orca-relay] assignment granted lane=${lane} hinted=true host=${relayHostLogDigest(claims.relayHostId)} cell=${assignment.cellId}`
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
