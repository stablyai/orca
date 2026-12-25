import type { ReserveRequest } from '../../cell/reservations/cell-reserve-contract.js'
import {
  type CellSeat,
  type CellSeatChange,
  type CellSeatFeedPage,
  CellSeatLog,
  type RecentlyLeftCellSeat
} from '../../cell/seats/cell-seat-log.js'
import type { HostSession } from './host-session.js'
import type { HostSessionContext } from './host-session-context.js'

// The seat log every director mirrors, and the session transitions it must record.
export class HostSeats {
  private readonly log: CellSeatLog

  constructor(private readonly now: HostSessionContext['now']) {
    this.log = new CellSeatLog(undefined, now)
  }

  seatOf(userId: string, relayHostId: string): CellSeat | undefined {
    return this.log.seatOf(userId, relayHostId)
  }

  recentlyLeftOf(userId: string, relayHostId: string): RecentlyLeftCellSeat | undefined {
    return this.log.recentlyLeftOf(userId, relayHostId)
  }

  list(): CellSeat[] {
    return this.log.seatList()
  }

  read(sinceSeq: number | null): CellSeatFeedPage {
    return { ...this.log.read(sinceSeq), seats: this.log.seatCount() }
  }

  book(directorId: string, item: ReserveRequest['items'][number]): void {
    this.log.append({
      kind: 'reserve',
      userId: item.userId,
      relayHostId: item.relayHostId,
      epoch: item.epoch,
      generation: 0,
      reservedBy: directorId,
      at: this.now()
    })
  }

  join(session: HostSession, reservedBy?: string): void {
    this.append(session, 'join', undefined, reservedBy)
  }

  leave(session: HostSession, closeCode: number): void {
    this.append(session, 'leave', closeCode)
  }

  // For a seat no session backs, so the change carries the seat's own generation.
  leaveSeat(seat: CellSeat, closeCode: number): void {
    this.log.append({
      kind: 'leave',
      userId: seat.userId,
      relayHostId: seat.relayHostId,
      epoch: seat.epoch,
      generation: seat.generation,
      closeCode,
      at: this.now()
    })
  }

  // Only a seated host's transition is a feed change; an orphaned one already left.
  markDrainOnly(session: HostSession): void {
    if (session.enterDrainOnly() && session.socket) {
      this.append(session, 'drain-only')
    }
  }

  // A refreshed token lifts an auth-expiry drain-only; a regional drain is never lifted here.
  markActive(session: HostSession): void {
    if (session.enterActive() && session.socket) {
      this.append(session, 'active')
    }
  }

  private append(
    session: HostSession,
    kind: CellSeatChange['kind'],
    closeCode?: number,
    reservedBy?: string
  ): void {
    this.log.append({
      kind,
      userId: session.identity.sub,
      relayHostId: session.relayHostId,
      epoch: session.assignmentEpoch,
      generation: session.generation,
      ...(kind === 'join' && (session.state === 'active' || session.state === 'drain-only')
        ? { state: session.state }
        : {}),
      ...(closeCode === undefined ? {} : { closeCode }),
      ...(reservedBy === undefined ? {} : { reservedBy }),
      at: this.now()
    })
  }
}
