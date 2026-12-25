import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import type WebSocket from 'ws'
import type { DemoteRequest } from '../../cell/reservations/cell-reserve-contract.js'
import { unbackedSeatReason } from '../../cell/seats/cell-seat-drift.js'
import { relayHostLogDigest } from '../../observability/relay-host-log-digest.js'
import { inReserveMode } from './cell-reserve-admission.js'
import type { HostDrains } from './host-drains.js'
import type { HostSeats } from './host-seats.js'
import { cellLogIdentity, hostSessionKey, type HostSessionContext } from './host-session-context.js'
import type { HostSessions } from './host-sessions.js'
import type { SeatDriftRepair } from './seat-drift-repair.js'

// A demoted duplicate keeps its splices this long, then closes so the desktop re-assigns.
const DEMOTION_CLOSE_MS = 60_000

export type SeatDemotionOutcome =
  | 'demoted'
  | 'already-demoted'
  | 'draining'
  | 'not-seated'
  | 'off'

export class SeatDemotions {
  // Seat key -> the demoted control socket. Its own set, not the drained hosts: it ends with
  // that socket (close, rebind or a new join), so a later booking here is a fresh seat.
  private readonly demotedSockets = new Map<string, WebSocket>()

  constructor(
    private readonly context: HostSessionContext,
    private readonly sessions: HostSessions,
    private readonly seats: HostSeats,
    private readonly driftRepair: SeatDriftRepair,
    private readonly drains: HostDrains
  ) {}

  hasSeat(key: string): boolean {
    return this.demotedSockets.has(key)
  }

  hasSocket(key: string, socket: WebSocket): boolean {
    return this.demotedSockets.get(key) === socket
  }

  end(key: string): void {
    this.demotedSockets.delete(key)
  }

  // A director names this seat the loser of a duplicate: stop taking phones for it now, and
  // close it once its splices have had time to finish. Repeats are one demotion.
  demote(request: DemoteRequest): SeatDemotionOutcome {
    // Only a reserve-mode cell takes demotions, so flipping admitMode back reverts the route.
    if (!inReserveMode(this.context)) {
      return 'off'
    }
    const session = this.sessions.get(request)
    const key = hostSessionKey(request.userId, request.relayHostId)
    // The seat the director saw: the same host rejoining here later is a different seat.
    const seat = this.seats.seatOf(request.userId, request.relayHostId)
    if (
      !session ||
      session.state === 'closed' ||
      !session.socket ||
      session.assignmentEpoch !== request.epoch ||
      seat?.joinedAt !== request.joinedAt
    ) {
      // Director named the exact logged seat; if no session backs it, repair the feed every director mirrors.
      const unbacked =
        seat?.epoch === request.epoch && seat.joinedAt === request.joinedAt
          ? unbackedSeatReason(seat, session)
          : null
      if (seat && unbacked) {
        this.driftRepair.repair(seat, session, unbacked, 'demote')
      }
      return 'not-seated'
    }
    // A drain already told this host to go: its own grace stands, never cut to the demotion's.
    if (this.drains.hasToldHost(session.relayHostId) || session.regionalDrain.attemptId) {
      return 'draining'
    }
    const socket = session.socket
    if (this.hasSocket(key, socket)) {
      return 'already-demoted'
    }
    this.demotedSockets.set(key, socket)
    this.seats.markDrainOnly(session)
    const timer = setTimeout(() => {
      if (this.hasSocket(key, socket)) {
        socket.close(RELAY_CLOSE_CODE.WRONG_CELL, 'seated on a newer cell')
      }
    }, DEMOTION_CLOSE_MS)
    timer.unref?.()
    console.warn(
      JSON.stringify({
        event: 'orca_relay_cell_seat_demoted',
        ...cellLogIdentity(this.context),
        relayHostIdDigest: relayHostLogDigest(session.relayHostId),
        assignmentEpoch: request.epoch
      })
    )
    return 'demoted'
  }
}
