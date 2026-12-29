import type { ShadowSeatDirectory } from '../../cell/seats/shadow-seat-directory.js'
import type { ReserveAssignment } from './reserve-assignment.js'
import {
  reconcileReserveLedger,
  RESERVE_LEDGER_RECONCILE_MS,
  type ReserveLedgerWriter
} from './reserve-ledger-writer.js'

// Mirrors the joins this director booked into rows, and reconciles every reserve seat against them.
export function startReserveLedgerMirror(input: {
  writer: ReserveLedgerWriter
  directory: ShadowSeatDirectory
  directorId: string
  placement: ReserveAssignment | undefined
  now?: () => number
  random?: () => number
}): void {
  const { writer, directory, directorId, placement } = input
  const clock = input.now ?? Date.now
  const random = input.random ?? Math.random
  directory.onBookedJoin = (join) => {
    if (join.reservedBy !== directorId) {
      return
    }
    writer.enqueue({
      userId: join.userId,
      relayHostId: join.relayHostId,
      cellId: join.cellId,
      epoch: join.epoch
    })
  }
  directory.onOutranked = (seat) => placement?.supersedeOutranked(seat)
  writer.start()
  const reserveSeats = () =>
    directory
      .cellIds()
      .filter((cellId) => directory.admitModeOf(cellId) === 'reserve')
      .flatMap((cellId) =>
        directory.seatsOnCell(cellId).map(({ userId, relayHostId, seat }) => ({
          userId,
          relayHostId,
          cellId,
          epoch: seat.epoch,
          joinedAt: seat.joinedAt
        }))
      )
  const reconcile = (): void => {
    void reconcileReserveLedger({
      writer,
      seats: reserveSeats,
      demote: (seat, row) => {
        placement?.demoteSeat(seat, 'reconcile')
        // The re-assign mints above the row, so the mirror can take it.
        placement?.raiseEpochFloor(seat, row.epoch)
        console.warn(
          JSON.stringify({
            event: 'orca_relay_reserve_ledger_seat_behind_row',
            cellId: seat.cellId,
            epoch: seat.epoch,
            rowEpoch: row.epoch
          })
        )
      },
      now: clock()
    })
      .catch(() => console.warn('[orca-relay] reserve ledger reconcile deferred'))
      .finally(schedule)
  }
  // Jittered, so five directors do not reconcile together.
  const schedule = (): void => {
    setTimeout(reconcile, RESERVE_LEDGER_RECONCILE_MS + random() * 60_000).unref?.()
  }
  // A restart loses the queue: the first run goes as soon as the map is complete.
  const bootedAt = clock()
  const firstRun = setInterval(() => {
    if (!directory.isComplete() && clock() - bootedAt < RESERVE_LEDGER_RECONCILE_MS) {
      return
    }
    clearInterval(firstRun)
    reconcile()
  }, 1_000)
  firstRun.unref?.()
}
