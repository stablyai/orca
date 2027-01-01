import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import type { SeatFeedCellState } from '../../cell/seats/seat-feed-cell-state.js'
import type { ShadowSeatDirectory } from '../../cell/seats/shadow-seat-directory.js'
import type { SeatFeedCell } from '../../cell/seats/shadow-seat-poller.js'
import type { HostMemory } from './reserve-host-memory.js'
import type { PlacementCell, ReservePlacer } from './reserve-placement.js'

// A leaver for these reasons was moved off its cell; it is not sent back there.
const NO_REJOIN_CLOSE_CODES: ReadonlySet<number> = new Set([
  RELAY_CLOSE_CODE.DRAINING,
  RELAY_CLOSE_CODE.WRONG_CELL
])

type StickySeat = {
  epoch: number
  // The cell restarted since it reported the seat, so it forgot it.
  forgotten: boolean
  cell: SeatFeedCell
  state: SeatFeedCellState
  placement: PlacementCell
}

// Cells the host may return to at its present epoch, newest join first. Each cell is judged only
// when asked for, after earlier sticky reserves settled.
export function* stickySeats(
  input: {
    directory: ShadowSeatDirectory
    cells: () => readonly SeatFeedCell[]
    placer: ReservePlacer
  },
  // Read again for each cell, because an earlier sticky reserve may have changed the map.
  placementCells: () => readonly PlacementCell[],
  host: HostMemory,
  now: number
): Generator<StickySeat, undefined> {
  const { directory, placer } = input
  for (const candidate of newestCandidates(host)) {
    const cell = input.cells().find((entry) => entry.cellId === candidate.cellId)
    const state = directory.cellState(candidate.cellId)
    const placement = placementCells().find((entry) => entry.cellId === candidate.cellId)
    if (!cell || !state || !placement || !placer.isCandidate(placement, cell.region, now)) {
      continue
    }
    if (!candidate.seated && !placer.hasSeat(placement)) {
      continue
    }
    const forgotten =
      candidate.incarnation !== undefined && candidate.incarnation !== state.incarnation
    yield { epoch: candidate.epoch, forgotten, cell, state, placement }
  }
}

type Candidate = {
  cellId: string
  epoch: number
  incarnation?: string
  seated: boolean
  joinedAt: number
}

function newestCandidates({ seats, left, rowFloor }: HostMemory): Candidate[] {
  const newest = Math.max(0, ...seats.map((seat) => seat.epoch), left?.epoch ?? 0)
  // A seat at or behind a row the reconcile demoted it for is never answered again.
  if (newest <= rowFloor) {
    return []
  }
  const candidates: Candidate[] = seats
    .filter((seat) => seat.state === 'active')
    .map((seat) => ({ ...seat, seated: true }))
  if (left && !NO_REJOIN_CLOSE_CODES.has(left.closeCode ?? 0)) {
    candidates.push({ ...left, seated: false, joinedAt: -1 })
  }
  return candidates
    .filter((candidate) => candidate.epoch === newest)
    .sort((first, second) => second.joinedAt - first.joinedAt)
}
