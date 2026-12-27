import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import { CONTROL_CONTINUITY_LIMITS } from '@orca-cloud/relay-contract/control-continuity'
import { RELAY_PROTOCOL_LIMITS } from '@orca-cloud/relay-contract/protocol-limits'
import type WebSocket from 'ws'
import { ControlRenewalBatch } from '../../control-leases/control-renewal-batch.js'
import { relayHostLogDigest } from '../../observability/relay-host-log-digest.js'
import { percentile } from '../../observability/relay-observability.js'
import { sendFrame } from './control-frames.js'
import { releaseActivitySettled } from './deferred-releases.js'
import type { HostSeats } from './host-seats.js'
import { type HostSession, sessionPlacementLogFields } from './host-session.js'
import { cellLogIdentity, type HostSessionContext } from './host-session-context.js'
import type { HostSessions } from './host-sessions.js'

// A pong claiming a multi-minute round trip is clock skew, not distance.
const CONTROL_RTT_MAX_PLAUSIBLE_MS = 120_000

const CONTROL_ACTIVITY_RENEWAL_INTERVAL_MS = RELAY_PROTOCOL_LIMITS.controlPingIntervalMs * 2
// Preserve the existing 75s renewal runway after doubling the successful-call interval.
const CONTROL_ACTIVITY_LEASE_MS =
  ASSIGNMENT_LIMITS.activityLeaseMs +
  CONTROL_ACTIVITY_RENEWAL_INTERVAL_MS -
  RELAY_PROTOCOL_LIMITS.controlPingIntervalMs

type RenewalAttempt = {
  session: HostSession
  socket: WebSocket
  activityId: string
  // Still the newest renewal of the control that asked for it.
  current: () => boolean
}

// Each control's ping cycle: renews its activity lease and closes it once it goes silent or expires.
export class ControlHeartbeats {
  // Batch heartbeat renewals per cell/window to replace per-host write transactions and avoid shared PostgreSQL buffer-header contention.
  private readonly renewals: ControlRenewalBatch

  constructor(
    private readonly context: HostSessionContext,
    private readonly sessions: HostSessions,
    private readonly seats: HostSeats
  ) {
    this.renewals = new ControlRenewalBatch(
      async (rows) => await context.assignments.renewControlActivities(rows),
      () => cellLogIdentity(context),
      (flush) => context.observer.recordControlRenewalFlush?.(flush)
    )
  }

  start(session: HostSession): void {
    session.startHeartbeat(() => this.beat(session), RELAY_PROTOCOL_LIMITS.controlPingIntervalMs)
  }

  recordPong(session: HostSession, echoedPingAt: unknown): void {
    session.liveness.ponged(this.context.now())
    this.recordRtt(session, echoedPingAt)
  }

  private beat(session: HostSession): void {
    if (!this.sessions.isCurrent(session) || session.state === 'closed') {
      session.stopHeartbeat()
      return
    }
    const now = this.context.now()
    if (!session.socket) {
      return
    }
    const { activityId } = session.lease
    if (activityId && session.lease.renewalDue(now)) {
      this.renew(session, session.socket, activityId, now)
    }
    if (session.liveness.msSinceLastPong(now) > 75_000) {
      session.socket.close(RELAY_CLOSE_CODE.PEER_DROPPED, 'control silence timeout')
      return
    }
    const expiresAt = session.identity.exp * 1000
    if (now > expiresAt + CONTROL_CONTINUITY_LIMITS.expiredAuthExistingSpliceGraceMs) {
      session.socket.close(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'relay authorization expired')
      return
    }
    if (now > expiresAt) {
      this.seats.markDrainOnly(session)
    }
    if (now > session.leaseExpiresAt) {
      sendFrame(session.socket, 'drain', { graceMs: 0, recovery: 'resolve-director' })
      session.socket.close(RELAY_CLOSE_CODE.DRAINING, 'control lease expired')
      return
    }
    session.liveness.pinged(now)
    sendFrame(session.socket, 'ping', { t: now })
  }

  private renew(
    session: HostSession,
    socket: WebSocket,
    activityId: string,
    startedAt: number
  ): void {
    const attempt = session.lease.startRenewal()
    const { authorityRevision } = session
    const current = (): boolean =>
      this.sessions.isCurrent(session) &&
      session.state !== 'closed' &&
      session.socket === socket &&
      socket.readyState === socket.OPEN &&
      session.lease.activityId === activityId &&
      session.authorityRevision === authorityRevision &&
      session.lease.awaitsRenewal(attempt)
    void this.renewals
      .enqueue({
        identity: session.storeIdentity,
        activityId,
        cellId: this.context.config.cellId,
        expiresAt: startedAt + CONTROL_ACTIVITY_LEASE_MS
      })
      .then(() => {
        if (!current()) {
          return
        }
        session.lease.completeRenewal(attempt, startedAt + CONTROL_ACTIVITY_RENEWAL_INTERVAL_MS)
      })
      .catch((error: unknown) =>
        this.handleRenewalFailure({ session, socket, activityId, current }, error)
      )
      // Terminal handler: a throw inside the async catch above (e.g. a
      // future await) must not become a process-killing rejection.
      .catch(() => {
        console.warn('[orca-relay] control activity renewal handling failed')
      })
  }

  private async handleRenewalFailure(renewal: RenewalAttempt, error: unknown): Promise<void> {
    if (!renewal.current()) {
      return
    }
    const { socket } = renewal
    switch (error instanceof Error ? error.message : null) {
      case 'assignment_not_found':
        socket.close(RELAY_CLOSE_CODE.DRAINING, 'control assignment missing')
        break
      case 'activity_cell_not_authoritative':
        // Completion fences a late drain-only heartbeat after all source work is gone.
        socket.close(RELAY_CLOSE_CODE.DRAINING, 'control migration completed')
        break
      case 'control_activity_not_found':
        await this.reacquireLostLease(renewal)
        break
      case 'control_activity_moved':
        socket.close(RELAY_CLOSE_CODE.DRAINING, 'control activity moved')
        break
      case 'assignment_lock_unavailable':
        // SKIP LOCKED defers this host, not the batch; next tick 15s vs 105s lease is safe, and flush metrics already count it.
        break
      default:
        console.warn('[orca-relay] control activity renewal failed')
    }
  }

  private async reacquireLostLease(renewal: RenewalAttempt): Promise<void> {
    const { session, socket, activityId, current } = renewal
    const { assignments, config, observer } = this.context
    try {
      await assignments.acquireActivity(session.storeIdentity, {
        activityId,
        kind: 'control',
        cellId: config.cellId
      })
      if (!current()) {
        // A replaced activity must not remain leased after its owner disappears.
        if (this.sessions.at(session.key)?.lease.activityId !== activityId) {
          void releaseActivitySettled(this.context, session.storeIdentity, activityId)
        }
        return
      }
      observer.recordControlActivityRecovery?.(true)
    } catch (error: unknown) {
      if (!current()) {
        return
      }
      observer.recordControlActivityRecovery?.(false)
      if (error instanceof Error && error.message === 'activity_cell_not_authoritative') {
        socket.close(RELAY_CLOSE_CODE.DRAINING, 'control migration completed')
        return
      }
      console.warn('[orca-relay] control activity recovery failed')
    }
  }

  private recordRtt(session: HostSession, echoedPingAt: unknown): void {
    if (!session.liveness.answerPing(echoedPingAt)) {
      return
    }
    const now = this.context.now()
    const rttMs = now - echoedPingAt
    if (rttMs < 0 || rttMs > CONTROL_RTT_MAX_PLAUSIBLE_MS) {
      return
    }
    this.context.observer.recordControlRtt?.(rttMs)
    const samples = session.liveness.addRttSample(rttMs, now)
    if (!samples) {
      return
    }
    console.log(
      JSON.stringify({
        event: 'orca_relay_host_control_rtt',
        ...cellLogIdentity(this.context),
        ...sessionPlacementLogFields(session),
        relayHostIdDigest: relayHostLogDigest(session.relayHostId),
        rttMsMedian: percentile(samples, 0.5),
        sampleCount: samples.length
      })
    )
  }
}
