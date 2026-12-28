import type { AssignmentLeaseClass } from '../../assignment/assignment-lease.js'
import type { CellAdmitMode, CellReserveBook } from '../../cell/reservations/cell-reserve-book.js'
import type { HostSessionContext } from './host-session-context.js'

// Reserve admission on a cell: what the per-cell switch says, and the booking book it admits from.
export type CellReserveAdmission = {
  mode: () => CellAdmitMode
  ticketEnforce: () => boolean
  dryRunEnabled: () => boolean
  // A real booking: a placing director is there (the dead-man's evidence).
  directorContact?: () => void
  // The switch file's flip-back pace, when set.
  reregisterInFlight?: () => number | undefined
  // The switch file's phone path; it acts only while the cell is in reserve mode.
  phonePath?: () => 'db' | 'memory'
  // The pool-pressure shed's condition: a hello memory cannot admit is shed, not queued.
  databaseShedding: () => boolean
  book: CellReserveBook
  verifyLease: (input: {
    lease: string | undefined
    userId: string
    relayHostId: string
    helloEpoch: number
  }) => Promise<AssignmentLeaseClass>
}

type ReserveModeSource = Pick<HostSessionContext, 'config' | 'reserveAdmission'>

// Reserve mode is only ever a cell's, and only while its applied switch says so.
export function inReserveMode(context: ReserveModeSource): boolean {
  return context.config.role === 'cell' && context.reserveAdmission?.mode() === 'reserve'
}

// The seat is authoritative only in reserve mode, so a dead-man trip or admitMode=db
// turns the memory phone path off for new phones too.
export function phonePathEffective(context: ReserveModeSource): 'db' | 'memory' {
  return inReserveMode(context) && context.reserveAdmission?.phonePath?.() === 'memory'
    ? 'memory'
    : 'db'
}
