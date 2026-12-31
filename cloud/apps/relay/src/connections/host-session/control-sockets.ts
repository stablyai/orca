import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import { CONTROL_CONTINUITY_LIMITS } from '@orca-cloud/relay-contract/control-continuity'
import { RELAY_HOST_CAPABILITY_PENDING_CONN_DETAILS } from '@orca-cloud/relay-contract/control-messages'
import type WebSocket from 'ws'
import type { RawData } from 'ws'
import { relayHostLogDigest } from '../../observability/relay-host-log-digest.js'
import { printableCloseReason } from '../control-close-reason-text.js'
import type { HostCloseReasonMemory } from '../host-close-reason-memory.js'
import type { ControlCommands } from './control-commands.js'
import { guardSessionTask, sendFrame } from './control-frames.js'
import type { ControlHeartbeats } from './control-heartbeats.js'
import { releaseControlActivity } from './deferred-releases.js'
import type { HostCapabilities } from './host-capabilities.js'
import type { HostSeats } from './host-seats.js'
import type { HostSession } from './host-session.js'
import type { HostSessionContext } from './host-session-context.js'
import type { HostSessions } from './host-sessions.js'
import type { PendingConnections } from './pending-connections.js'
import type { SeatDemotions } from './seat-demotions.js'

// A session's control socket from wiring to close, and the orphan grace after it.
export class ControlSockets {
  constructor(
    private readonly context: HostSessionContext,
    private readonly sessions: HostSessions,
    private readonly capabilities: HostCapabilities,
    private readonly hostCloseReasons: HostCloseReasonMemory,
    private readonly seats: HostSeats,
    private readonly demotions: SeatDemotions,
    private readonly pendingConnections: PendingConnections,
    private readonly heartbeats: ControlHeartbeats,
    private readonly commands: ControlCommands
  ) {}

  wire(session: HostSession): void {
    const socket = session.socket!
    const wiredAt = this.context.now()
    session.markWired(wiredAt)
    this.recordClose(session, socket, wiredAt)
    socket.on('message', (raw, isBinary) => this.receive(session, socket, raw, isBinary))
    socket.once('close', () => this.orphan(session, socket))
    this.heartbeats.start(session)
  }

  sendHelloAck(session: HostSession): void {
    if (!session.socket) {
      return
    }
    // Capability-gate pairing/device details: hosts missing conn-open otherwise cannot dial pending connections, while legacy decoders reject new fields.
    const details = this.capabilities.has(
      session.socket,
      RELAY_HOST_CAPABILITY_PENDING_CONN_DETAILS
    )
    sendFrame(session.socket, 'host-hello-ack', {
      v: 1,
      generation: session.generation,
      controlResumeSecret: session.controlResumeSecret,
      leaseExpiresAt: session.leaseExpiresAt,
      activeConnIds: session.connections.attachedIds(),
      pendingConns: [...session.connections.pendingConnections()].map((pending) => ({
        connId: pending.connId,
        connTicket: pending.connTicket,
        ...(details
          ? {
              kind: pending.reservation.credentialKind,
              relayDeviceId: pending.reservation.relayDeviceId
            }
          : {})
      }))
    })
  }

  private recordClose(session: HostSession, socket: WebSocket, wiredAt: number): void {
    // Capture build per socket before rebind updates session.appVersion; predecessor’s later close must not log successor’s build.
    const { appVersion } = session
    let socketError: string | null = null
    // Why: an unhandled ws 'error' (e.g. an oversize control frame) would
    // otherwise throw process-wide; the message also explains the close below.
    socket.on('error', (error) => {
      socketError ??= error.message
    })
    socket.once('close', (code, reason) => {
      this.context.observer.recordControlClose?.(code)
      // Guarded on identity: a predecessor retired by a rebind must not stamp a
      // cause onto the live session that replaced it.
      if (session.socket === socket) {
        this.hostCloseReasons.record(session.key, reason)
        // However it closed, a demoted seat was moved: it may not rejoin here from memory.
        const demoted = this.demotions.hasSocket(session.key, socket)
        if (demoted) {
          this.demotions.end(session.key)
        }
        this.seats.leave(session, demoted ? RELAY_CLOSE_CODE.WRONG_CELL : code)
      }
      const counts = session.connections.countsForCloseLog()
      // One line per control close makes reconnect churners attributable by
      // host digest without exposing the raw relay host id.
      const fields = [
        `host=${relayHostLogDigest(session.relayHostId)}`,
        `gen=${session.generation}`,
        `state=${session.state}`,
        `ageMs=${this.context.now() - wiredAt}`,
        `app=${JSON.stringify(printableCloseReason(appVersion))}`,
        `splices=${counts.splices}`,
        `pending=${counts.pending}`,
        `code=${code}`,
        `reason=${JSON.stringify(printableCloseReason(reason))}`
      ]
      if (socketError !== null) {
        fields.push(`error=${JSON.stringify(printableCloseReason(socketError))}`)
      }
      console.warn(`[orca-relay] control closed ${fields.join(' ')}`)
    })
  }

  private receive(session: HostSession, socket: WebSocket, raw: RawData, isBinary: boolean): void {
    if (isBinary || (session.state !== 'active' && session.state !== 'drain-only')) {
      return
    }
    try {
      const parsed = JSON.parse(raw.toString()) as Record<string, unknown>
      if (parsed.type === 'pong') {
        this.heartbeats.recordPong(session, parsed.t)
        return
      }
      if (parsed.type === 'auth-refresh') {
        // Close the socket the message arrived on: after a rebind,
        // session.socket already points at the successor.
        guardSessionTask(
          () => this.commands.refreshToken(session, socket, raw),
          socket,
          'auth refresh'
        )
        return
      }
      guardSessionTask(
        () => this.commands.run(session, parsed.type, raw),
        socket,
        'control command'
      )
    } catch {
      socket.close(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid control JSON')
    }
  }

  private orphan(session: HostSession, socket: WebSocket): void {
    if (session.socket !== socket || session.state === 'closed') {
      return
    }
    session.loseSocket()
    session.startOrphanGrace(() => {
      session.close()
      session.connections.closeSplices()
      this.pendingConnections.forgetOwners(session)
      this.sessions.remove(session)
      void releaseControlActivity(this.context, session)
    }, CONTROL_CONTINUITY_LIMITS.orphanGraceMs)
  }
}
