import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import { RELAY_HOST_CAPABILITY_IDLE_REGIONAL_REHOME } from '@orca-cloud/relay-contract/control-messages'
import { RELAY_PROTOCOL_LIMITS } from '@orca-cloud/relay-contract/protocol-limits'
import type WebSocket from 'ws'
import type { RelayTokenClaims } from '../../authentication/relay-token-verifier.js'
import { isRelayDatabaseTransientError } from '../../database/relay-database-transient-error.js'
import {
  type PostProofCloseCause,
  postProofCloseCause,
  PostProofCloseLog
} from '../../observability/post-proof-close-log.js'
import type { HostCloseReasonMemory } from '../host-close-reason-memory.js'
import { inReserveMode } from './cell-reserve-admission.js'
import type { ControlSockets } from './control-sockets.js'
import { releaseActivitySettled, releaseControlActivity } from './deferred-releases.js'
import type { HostCapabilities } from './host-capabilities.js'
import type { HostDrains } from './host-drains.js'
import type { HostSeats } from './host-seats.js'
import { HostSession } from './host-session.js'
import { hostSessionKey, type HostSessionContext } from './host-session-context.js'
import type { HostSessions } from './host-sessions.js'
import type { IdleCutovers } from './idle-cutovers.js'
import type { PendingConnections } from './pending-connections.js'
import type { SeatDemotions } from './seat-demotions.js'

// Hosts abandon connects after 15s; waiting much longer than that behind a
// stalled predecessor only accumulates doomed sockets.
const ACTIVATION_QUEUE_WAIT_MS = 30_000

// Finite 6h grant bounds missed drains/passive rebalance while cutting activation traffic ~6×. JWT and silence checks stay independent; symmetric jitter disperses cohorts without changing mean rebind rate.
const CONTROL_LEASE_MS = 6 * 60 * 60 * 1000
const CONTROL_LEASE_JITTER_MS = 30 * 60 * 1000

// A control whose host proved its key, and the session the proof was made against.
export type ProvenControl = {
  socket: WebSocket
  identity: RelayTokenClaims
  existing: HostSession | null
  generation: number
  rebind: boolean
  assignmentEpoch: number
  appVersion: string
  connectionInclusionWatermark?: number
  // Present when the hello was admitted from memory: no database registration.
  reserved?: { reservedBy?: string }
}

// Turns proven controls into sessions, one at a time per host.
export class ControlActivations {
  private readonly queues = new Map<string, Promise<void>>()
  private readonly postProofCloses: PostProofCloseLog

  constructor(
    private readonly context: HostSessionContext,
    private readonly random: () => number,
    private readonly sessions: HostSessions,
    private readonly capabilities: HostCapabilities,
    private readonly hostCloseReasons: HostCloseReasonMemory,
    private readonly idleCutovers: IdleCutovers,
    private readonly drains: HostDrains,
    private readonly seats: HostSeats,
    private readonly demotions: SeatDemotions,
    private readonly pendingConnections: PendingConnections,
    private readonly controlSockets: ControlSockets
  ) {
    this.postProofCloses = new PostProofCloseLog(context.observer)
  }

  activate(control: ProvenControl): Promise<void> {
    const { socket, identity, existing } = control
    const release = this.idleCutovers.beginWork(identity.relayHostId)
    if (!release) {
      this.refuse(control, RELAY_CLOSE_CODE.WRONG_CELL, 'idle cutover in progress')
      return Promise.resolve()
    }
    const key = hostSessionKey(identity.sub, identity.relayHostId)
    const previous = this.queues.get(key) ?? Promise.resolve()
    // The timeout only fails this waiting socket; the queue entry still chains
    // behind the stalled predecessor so activations never run concurrently.
    let queueWaitExpired = false
    const queueWaitTimer = setTimeout(() => {
      queueWaitExpired = true
      this.refuse(
        control,
        RELAY_CLOSE_CODE.LIMIT_EXCEEDED,
        'control activation queue stalled',
        undefined,
        'host closed while queued'
      )
    }, ACTIVATION_QUEUE_WAIT_MS)
    queueWaitTimer.unref?.()
    const activation = previous
      .catch(() => undefined)
      .then(async () => {
        clearTimeout(queueWaitTimer)
        if (queueWaitExpired) {
          return
        }
        if (socket.readyState !== socket.OPEN) {
          this.recordHangUp(control, 'host closed while queued')
          return
        }
        if (this.sessions.at(key) !== existing) {
          this.refuse(control, RELAY_CLOSE_CODE.PEER_DROPPED, 'control activation superseded')
          return
        }
        await this.activateCurrent(control, key)
      })
    this.queues.set(key, activation)
    const cleanup = (): void => {
      release()
      if (this.queues.get(key) === activation) {
        this.queues.delete(key)
      }
    }
    void activation.then(cleanup, cleanup)
    return activation
  }

  private async activateCurrent(control: ProvenControl, key: string): Promise<void> {
    const { socket, existing, generation, rebind, assignmentEpoch, reserved } = control
    const { config, assignments } = this.context
    const identity = { userId: control.identity.sub, relayHostId: control.identity.relayHostId }
    let controlActivityId: string | null = null
    // Admitted from memory, but the cell left reserve mode before the proof landed: lease now.
    if (config.role === 'cell' && !(reserved && inReserveMode(this.context))) {
      try {
        controlActivityId = await assignments.activateControl(identity, {
          cellId: config.cellId,
          assignmentEpoch,
          generation,
          connectionInclusionWatermark: control.connectionInclusionWatermark,
          idleRegionalRehome: this.capabilities.has(
            socket,
            RELAY_HOST_CAPABILITY_IDLE_REGIONAL_REHOME
          ),
          cellIncarnation: this.context.cellIncarnation
        })
        await assignments.markMigrationTargetRegistered(identity, {
          cellId: config.cellId,
          assignmentEpoch
        })
      } catch (error) {
        // A failure after activateControl succeeded must not strand the
        // acquired control activity until lease expiry.
        if (controlActivityId) {
          void releaseActivitySettled(this.context, identity, controlActivityId)
        }
        this.refuse(
          control,
          RELAY_CLOSE_CODE.WRONG_CELL,
          'assignment changed during host proof',
          postProofCloseCause(error, isRelayDatabaseTransientError)
        )
        return
      }
    }
    if (this.drains.isCellDraining() || socket.readyState !== socket.OPEN) {
      if (controlActivityId) {
        void releaseActivitySettled(this.context, identity, controlActivityId)
      }
      if (socket.readyState === socket.OPEN) {
        this.refuse(control, RELAY_CLOSE_CODE.DRAINING, 'relay draining')
      } else {
        this.recordHangUp(control, 'host closed during activation')
      }
      return
    }
    // Recheck after awaited activation: orphan/drain may remove existing or another activation take its generation. Reviving it creates connected, listed ghosts outside the map; redial instead.
    if (
      this.sessions.at(key) !== existing ||
      (!rebind && generation <= this.sessions.generationFloor(key))
    ) {
      if (controlActivityId) {
        void releaseActivitySettled(this.context, identity, controlActivityId)
      }
      this.refuse(control, RELAY_CLOSE_CODE.PEER_DROPPED, 'control activation superseded')
      return
    }
    if (existing) {
      this.context.observer.recordReconnect()
    }
    if (rebind && existing) {
      this.rebind(existing, control, controlActivityId)
      return
    }
    if (existing) {
      this.supersede(existing)
    }
    this.seat(control, controlActivityId)
  }

  private rebind(
    session: HostSession,
    control: ProvenControl,
    controlActivityId: string | null
  ): void {
    const { now } = this.context
    const previousSocket = session.socket
    session.endOrphanGrace()
    session.rebind({ ...control, controlActivityId })
    session.extendControlLease(this.controlLeaseExpiresAt())
    session.liveness.restart(now())
    session.lease.scheduleRenewal(now() + RELAY_PROTOCOL_LIMITS.controlPingIntervalMs)
    this.controlSockets.wire(session)
    this.controlSockets.sendHelloAck(session)
    this.demotions.end(session.key)
    this.seats.join(session, control.reserved?.reservedBy)
    if (session.regionalDrain.attemptId) {
      this.drains.repeatRegionalDrain(session)
    }
    previousSocket?.close(RELAY_CLOSE_CODE.PEER_DROPPED, 'control rebound')
  }

  // Its phones cannot follow: a newer generation starts with none.
  private supersede(session: HostSession): void {
    session.close()
    session.stopTimers()
    session.connections.keepCountsForCloseLog()
    session.connections.closeSplices()
    this.pendingConnections.rejectAll(session, RELAY_CLOSE_CODE.PEER_DROPPED)
    session.socket?.close(RELAY_CLOSE_CODE.PEER_DROPPED, 'replaced by a newer generation')
    void releaseControlActivity(this.context, session)
  }

  private seat(control: ProvenControl, controlActivityId: string | null): void {
    const { now } = this.context
    const session = new HostSession({
      ...control,
      controlActivityId,
      wiredAt: now(),
      leaseExpiresAt: this.controlLeaseExpiresAt(),
      lastPongAt: now(),
      renewalDueAt: now() + RELAY_PROTOCOL_LIMITS.controlPingIntervalMs
    })
    // A host that proved itself again is not signed out, whatever it said last.
    this.hostCloseReasons.forget(session.key)
    this.sessions.add(session)
    this.demotions.end(session.key)
    this.controlSockets.wire(session)
    this.controlSockets.sendHelloAck(session)
    this.seats.join(session, control.reserved?.reservedBy)
  }

  // Uniform over [CONTROL_LEASE_MS - jitter, CONTROL_LEASE_MS + jitter).
  private controlLeaseExpiresAt(): number {
    const offset = Math.floor((this.random() * 2 - 1) * CONTROL_LEASE_JITTER_MS)
    return this.context.now() + CONTROL_LEASE_MS + offset
  }

  private refuse(
    control: ProvenControl,
    code: number,
    reason: string,
    cause?: PostProofCloseCause,
    hungUpReason = 'host closed during activation'
  ): void {
    const { socket } = control
    // A host that already hung up got no close frame from us; log what happened instead.
    const open = socket.readyState === socket.OPEN
    socket.close(code, reason)
    if (open) {
      this.postProofCloses.record({ ...refusedHost(control), code, reason, cause })
    } else {
      this.recordHangUp(control, hungUpReason)
    }
  }

  private recordHangUp(control: ProvenControl, reason: string): void {
    this.postProofCloses.record({ ...refusedHost(control), code: null, reason })
  }
}

function refusedHost({ identity, generation, appVersion }: ProvenControl) {
  return { relayHostId: identity.relayHostId, generation, appVersion }
}
