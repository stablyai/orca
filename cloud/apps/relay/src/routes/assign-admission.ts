import type { Context } from 'hono'
import type { ResolvedRelayAssignment } from '../assignment/assignment-types.js'
import { RelayDrainReturnAdmission } from '../assignment/public-admission/drain-return-admission.js'
import type { AssignmentAdmissionRejection } from '../assignment/public-admission/public-assignment-admission.js'
import type { RelayConfig } from '../config.js'
import { isRelayDatabaseTransientError } from '../database/relay-database-transient-error.js'
import type { AssignmentAdmissionLane } from '../observability/relay-runtime-observer.js'
import { logAssignmentRejection } from './assignment-rejection-log.js'
import { operationError } from './operation-error.js'
import type { PublicAssignmentLane } from './public-assignment-lane.js'
import type { RelayAppOperations } from './relay-app-operations.js'
import { createStickyAssignmentLane } from './sticky-assignment-lane.js'

type AssignIdentity = { userId: string; relayHostId: string }

type AssignAdmission =
  | { kind: 'rejected'; response: Response }
  | {
      kind: 'admitted'
      lane: AssignmentAdmissionLane
      lease: { release(): void }
      // Charges the sticky slot's SQL to its request; any other lane runs work as is.
      measureHeld: <T>(work: () => Promise<T>) => Promise<T>
    }

const runUnmeasured = <T>(work: () => Promise<T>): Promise<T> => work()

const rejected = (response: Response): AssignAdmission => ({ kind: 'rejected', response })

export function createAssignAdmission(
  config: RelayConfig,
  operations: Pick<
    RelayAppOperations,
    | 'assignments'
    | 'recordAssignmentAdmission'
    | 'recordAssignmentRejectionReason'
    | 'recordDrainReturnRetryAfter'
    | 'recordAdmissionServiceMs'
    | 'recordAssignmentUnavailable'
    | 'recordStickySlot'
  >,
  {
    drainReturnConcurrency,
    publicAssignmentAdmission,
    compareShadowSeats,
    rejectPublicAssignment,
    logAdmissionRejection
  }: PublicAssignmentLane
) {
  const { stickyAssignmentAdmission, rejectStickyAssignment, timeStickySlot } =
    createStickyAssignmentLane(config, operations)
  // Classified server-side from the host's own assignment row, never from a
  // client claim: only a host whose home is roll-isolated reaches this lane.
  const drainReturnAdmission = new RelayDrainReturnAdmission(publicAssignmentAdmission, {
    maxConcurrent: Math.max(1, drainReturnConcurrency),
    maxRetryAfterSeconds: config.drainReturnMaxRetryAfterSeconds ?? 300,
    onServiceMs: (durationMs) => operations.recordAdmissionServiceMs?.('drain-return', durationMs)
  })

  const admitDrainReturn = async (
    context: Context,
    relayHostId: string
  ): Promise<AssignAdmission> => {
    const drainReturn = await drainReturnAdmission.acquire(relayHostId)
    if (drainReturn.kind === 'deferred') {
      operations.recordAssignmentAdmission?.('drain-return-deferred')
      operations.recordAssignmentRejectionReason?.('drain-return', drainReturn.reason)
      operations.recordDrainReturnRetryAfter?.(drainReturn.retryAfterSeconds)
      operations.recordAssignmentUnavailable?.('drain-return-deferred')
      logAdmissionRejection({
        route: 'assign',
        lane: 'drain-return',
        hinted: true,
        relayHostId,
        reason: drainReturn.reason,
        retryAfterSeconds: drainReturn.retryAfterSeconds
      })
      context.header('Retry-After', String(drainReturn.retryAfterSeconds))
      return rejected(context.json({ error: 'assignments_temporarily_unavailable' }, 503))
    }
    operations.recordAssignmentAdmission?.('drain-return')
    return {
      kind: 'admitted',
      lane: 'drain-return',
      lease: drainReturn.lease,
      measureHeld: runUnmeasured
    }
  }

  // Null when no row backs the hint: the ask joins the placement lane with today's semantics.
  const admitReconnect = async (
    context: Context,
    identity: AssignIdentity
  ): Promise<AssignAdmission | null> => {
    const { relayHostId } = identity
    let rejection: AssignmentAdmissionRejection | undefined
    const queuedAt = performance.now()
    const stickySlot = await stickyAssignmentAdmission.acquire(relayHostId, (reason) => {
      rejection = reason
    })
    if (!stickySlot) {
      operations.recordAssignmentAdmission?.('sticky-rejected')
      operations.recordAssignmentUnavailable?.('sticky-lane')
      logAdmissionRejection({
        route: 'assign',
        lane: 'sticky',
        hinted: true,
        relayHostId,
        reason: rejection
      })
      return rejected(rejectStickyAssignment(context))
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
          relayHostId,
          reason: operationError(error)
        })
        operations.recordAssignmentUnavailable?.('sticky-verify-database')
        return rejected(rejectStickyAssignment(context))
      }
      throw error
    }
    compareShadowSeats('sticky-verify', identity, verified)
    if (verified?.homeCellRollIsolated && drainReturnConcurrency > 0) {
      // The sticky slot covered only the verification read; the re-placement
      // that follows is the drain lane's work, not the sticky lane's.
      fastLane.release()
      return await admitDrainReturn(context, relayHostId)
    }
    if (verified) {
      operations.recordAssignmentAdmission?.('sticky')
      return { kind: 'admitted', lane: 'sticky', lease: fastLane, measureHeld: fastLane.measure }
    }
    fastLane.release()
    return null
  }

  const admitPlacement = async (
    context: Context,
    relayHostId: string,
    hinted: boolean
  ): Promise<AssignAdmission> => {
    let rejection: AssignmentAdmissionRejection | undefined
    const lease = await publicAssignmentAdmission.acquire(relayHostId, (reason) => {
      rejection = reason
    })
    operations.recordAssignmentAdmission?.(lease ? 'placement' : 'placement-rejected')
    if (!lease) {
      logAdmissionRejection({
        route: 'assign',
        lane: 'placement',
        hinted,
        relayHostId,
        reason: rejection
      })
      operations.recordAssignmentUnavailable?.('placement-lane')
      return rejected(rejectPublicAssignment(context))
    }
    return { kind: 'admitted', lane: 'placement', lease, measureHeld: runUnmeasured }
  }

  return {
    admit: async (
      context: Context,
      identity: AssignIdentity,
      hinted: boolean
    ): Promise<AssignAdmission> =>
      (hinted ? await admitReconnect(context, identity) : null) ??
      (await admitPlacement(context, identity.relayHostId, hinted)),
    rejectInLane: (context: Context, lane: AssignmentAdmissionLane): Response =>
      lane === 'placement' ? rejectPublicAssignment(context) : rejectStickyAssignment(context)
  }
}
