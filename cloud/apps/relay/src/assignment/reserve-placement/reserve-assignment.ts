import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import {
  RELAY_DEFAULT_REGION,
  RELAY_REGIONS,
  type RelayRegion
} from '@orca-cloud/relay-contract/relay-regions'
import type { AssignmentIdentity, AssignOptions, RelayAssignment } from '../assignment-types.js'
import { CELL_RESERVE_TTL_MS } from '../../cell/reservations/cell-reserve-contract.js'
import type { CellReserveClient } from '../../cell/reservations/cell-reserve-client.js'
import type { RehomeTargetRoom, ReserveRehome } from './reserve-rehome.js'
import { mintEpoch, type PlacementCell, type ReservePlacer } from './reserve-placement.js'
import { type ReserveCellStatusAnswer, reserveCellStatus } from './reserve-cell-status.js'
import { ReserveEpochMemory } from './reserve-epoch-memory.js'
import { ReservePlacementTally } from './reserve-placement-summary.js'
import { type DemotedSeat, type DemoteVia, ReserveSeatDemotion } from './reserve-seat-demotion.js'
import { stickySeats } from './sticky-seats.js'
import { placementCells } from './placement-cells.js'
import { type HostMemory, recallHost } from './reserve-host-memory.js'
import type { OutrankedSeat } from '../../cell/seats/shadow-seat.js'
import type { ShadowSeatDirectory } from '../../cell/seats/shadow-seat-directory.js'
import type { SeatFeedCell } from '../../cell/seats/shadow-seat-poller.js'

// Director estimates/picks from its memory map, but the cell decides every booking; other hosts retain database placement.

// A starting director waits this long for every live cell before it answers.
const RESERVE_STARTUP_GATE_MS = 30_000

export type ReservePlacementMode = 'off' | 'dry-run' | 'on'

export class ReservePaceError extends Error {
  // drained: the host was re-asking off a draining cell, so the 503 is the drain's, not a fault.
  constructor(
    readonly retryAfterSeconds: number,
    readonly drained = false
  ) {
    super('reserve_cells_paced')
  }
}

export type ReservePlan =
  | { kind: 'answer'; assignment: RelayAssignment; lane: 'sticky' | 'placement' | 'rehome' }
  | {
      kind: 'retry'
      retryAfterSeconds: number
      reason: 'map-incomplete' | 'database' | 'paced' | 'paced-drained'
    }
  | ({ kind: 'database' } & Pick<
      AssignOptions,
      'epochFloor' | 'placeFresh' | 'regionReserve' | 'reserveSpill'
    >)

// The WRONG_CELL row read's bound: well under a database stall (5-7 s).
const RESERVE_WRONG_CELL_ROW_READ_MS = 1_000

// One fresh placement: the host, where it wants to be, and what it must outrank.
type FreshPlacement = {
  identity: AssignmentIdentity
  region: RelayRegion
  epochFloor: number
  host: HostMemory
}

// Rejects after `ms`; the read itself still settles later, and its failure is swallowed.
async function withinMs<T>(read: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('row_read_timeout')), ms)
  })
  read.catch(() => undefined)
  try {
    return await Promise.race([read, timeout])
  } finally {
    clearTimeout(timer)
  }
}

export class ReserveAssignment {
  private readonly tally: ReservePlacementTally
  private readonly demotion: ReserveSeatDemotion
  private readonly epochs = new ReserveEpochMemory()

  constructor(
    private readonly input: {
      mode: ReservePlacementMode
      directory: ShadowSeatDirectory
      cells: () => readonly SeatFeedCell[]
      startedAt: number
      placer: ReservePlacer
      client: CellReserveClient
      // One primary-key read of the host's row: only for a host the map has never seen.
      readRow: (
        identity: AssignmentIdentity
      ) => Promise<{ cellId: string; assignmentEpoch: number } | null>
      // Skip optional WRONG_CELL reads while pool waits, avoiding timed-out queries stacking behind a stall.
      databaseBusy?: () => boolean
      // Rehome on reconnect; absent or at 0% it never runs.
      rehome?: ReserveRehome
      now?: () => number
      random?: () => number
      log?: (line: string) => void
    }
  ) {
    const log = input.log ?? ((line: string) => console.log(line))
    this.tally = new ReservePlacementTally(input.directory, log, this.now())
    this.demotion = new ReserveSeatDemotion(input, log, () => {
      this.tally.counts.supersedes += 1
    })
  }

  // What this director actually does; the deploy guard reads it through runtime-status.
  get placementMode(): ReservePlacementMode {
    return this.input.mode
  }

  private now(): number {
    return (this.input.now ?? Date.now)()
  }

  private random(): number {
    return (this.input.random ?? Math.random)()
  }

  placementCells(dryRun = false): PlacementCell[] {
    return placementCells(this.input.directory, this.input.cells(), dryRun)
  }

  private hasReserveCells(): boolean {
    return this.input.directory
      .cellIds()
      .some((cellId) => this.input.directory.placementModeOf(cellId) === 'reserve')
  }

  async plan(
    identity: AssignmentIdentity,
    // regionCorrection: the reply carries a region window bound to the database row.
    // preferred: `region` is the host's own preference, not the default.
    request: {
      reconnect: boolean
      region: RelayRegion
      regionCorrection?: boolean
      preferred?: boolean
    }
  ): Promise<ReservePlan> {
    this.tally.flushIfDue(this.now(), this.input.mode)
    if (this.input.mode === 'off') {
      return { kind: 'database' }
    }
    if (this.input.mode === 'dry-run') {
      if (request.regionCorrection) {
        return { kind: 'database' }
      }
      return {
        kind: 'database',
        placeFresh: async () => await this.dryRun(identity, request.region)
      }
    }
    if (!this.hasReserveCells()) {
      return { kind: 'database' }
    }
    const now = this.now()
    const { directory } = this.input
    // Until every live cell has answered, only a host that may be on an unheard cell waits.
    const incomplete = this.mapIncomplete(now)
    const host = recallHost(directory, this.epochs, identity, now)
    const { seats, left } = host
    const known = [...host.epochs]
    let row: { cellId: string; assignmentEpoch: number } | null = null
    // Read the row after WRONG_CELL so every director mints above it, including directors that only saw the leave.
    const leftWrongCell =
      left?.closeCode === RELAY_CLOSE_CODE.WRONG_CELL && !(this.input.databaseBusy?.() ?? false)
    if ((known.length === 0 && !request.regionCorrection) || leftWrongCell) {
      try {
        // WRONG_CELL read is bounded/optional: known hosts can recover via reconcile; never-seen hosts require the row.
        row =
          known.length === 0
            ? await this.input.readRow(identity)
            : await withinMs(this.input.readRow(identity), RESERVE_WRONG_CELL_ROW_READ_MS)
      } catch {
        // Without row or map history the epoch cannot be minted safely; known hosts retain placement during DB outages.
        if (known.length === 0) {
          this.tally.counts.retries.database += 1
          return { kind: 'retry', retryAfterSeconds: 2, reason: 'database' }
        }
      }
      if (row) {
        known.push(row.assignmentEpoch)
      }
    }
    // Its own booking raises the floor but never replaces a row read: another director may have booked higher since.
    const epochFloor = Math.max(0, ...known, this.epochs.bookingOf(identity)?.epoch ?? 0)
    const fresh: FreshPlacement = {
      identity,
      region: request.region,
      epochFloor,
      host
    }
    const lastCellId = seats[0]?.cellId ?? left?.cellId ?? row?.cellId
    if (request.reconnect && request.preferred && !incomplete && known.length > 0) {
      const rehomed = await this.rehome(fresh, now)
      if (rehomed) {
        return { kind: 'answer', assignment: rehomed, lane: 'rehome' }
      }
    }
    // Region-window exchange belongs to the database lane; bypass memory/share draws and offer only complete-map in-region fallback.
    if (request.regionCorrection) {
      if (incomplete) {
        return { kind: 'database' }
      }
      // A never-seen host's spill mints above the row the database lane read.
      const reserveSpill = this.reserveSpill(fresh)
      return known.length === 0
        ? { kind: 'database', reserveSpill }
        : {
            kind: 'database',
            regionReserve: this.regionReserve(fresh, now),
            reserveSpill
          }
    }
    if (incomplete) {
      if (lastCellId !== undefined && directory.cellState(lastCellId)?.status === 'pending') {
        this.tally.counts.retries.mapIncomplete += 1
        return { kind: 'retry', retryAfterSeconds: 1, reason: 'map-incomplete' }
      }
      // Fresh placement waits for the full map; today's path places meanwhile.
      if (lastCellId === undefined) {
        return { kind: 'database', epochFloor }
      }
    }

    if (request.reconnect) {
      const sticky = await this.stickyFromMemory(identity, host, now)
      if (sticky) {
        this.tally.counts.sticky += 1
        return { kind: 'answer', assignment: sticky, lane: 'sticky' }
      }
    }
    const placeFresh = async (): Promise<RelayAssignment | null> => await this.placeFresh(fresh)
    const regionReserve = this.regionReserve(fresh, now)
    const reserveSpill = incomplete ? undefined : this.reserveSpill(fresh)
    // Last-seen cell determines ownership: database cells retain sticky placement; reserve cells book only fresh placements.
    const lastOnReserve =
      lastCellId !== undefined && directory.placementModeOf(lastCellId) === 'reserve'
    if (!lastOnReserve && (seats.length > 0 || left !== undefined || row !== null)) {
      return { kind: 'database', epochFloor, placeFresh, regionReserve, reserveSpill }
    }
    const placed = await placeFresh()
    if (placed) {
      if (host.drainedFrom !== undefined) {
        this.tally.countDrainReplaced(identity, host.drainedFrom, placed)
      }
      return { kind: 'answer', assignment: placed, lane: 'placement' }
    }
    return { kind: 'database', epochFloor, regionReserve, reserveSpill }
  }

  private mapIncomplete(now: number): boolean {
    return (
      !this.input.directory.isComplete() && now - this.input.startedAt < RESERVE_STARTUP_GATE_MS
    )
  }

  // The reserve-aware cell-status view, or why this director cannot vouch for the cell now.
  cellStatus(cellId: string, runtimeIncarnation: string | undefined): ReserveCellStatusAnswer {
    const now = this.now()
    if (this.input.mode !== 'on') {
      return { ok: false, reason: 'placement-off' }
    }
    if (this.mapIncomplete(now)) {
      return { ok: false, reason: 'map-incomplete' }
    }
    const { directory, placer } = this.input
    return reserveCellStatus({
      state: directory.cellState(cellId),
      runtimeIncarnation,
      admitMode: directory.placementModeOf(cellId),
      placement: this.placementCells().find((cell) => cell.cellId === cellId),
      placer,
      now
    })
  }

  // Share-draw losers try database in-region, then reserve fallback, then spill; absent reserve room retains database behavior.
  private regionReserve(fresh: FreshPlacement, now: number): AssignOptions['regionReserve'] {
    const hasRoom = this.placementCells().some(
      (cell) =>
        this.input.placer.isCandidate(cell, fresh.region, now) && this.input.placer.hasSeat(cell)
    )
    if (!hasRoom) {
      return undefined
    }
    return async () => {
      const placed = await this.placeFresh(fresh, { regionFull: true })
      if (placed) {
        this.tally.counts.regionKept += 1
      }
      return placed
    }
  }

  // After database exhausts all cells, try reserve regions own-first without share draw; pace only if none places.
  private reserveSpill(fresh: FreshPlacement): NonNullable<AssignOptions['reserveSpill']> {
    const { region } = fresh
    return async ({ skipOwnRegion, rowEpoch }) => {
      const epochFloor = Math.max(fresh.epochFloor, rowEpoch)
      const now = this.now()
      let paced: ReservePaceError | undefined
      for (const target of [region, ...RELAY_REGIONS.filter((other) => other !== region)]) {
        const hasRoom =
          !(skipOwnRegion && target === region) &&
          this.placementCells().some(
            (cell) =>
              this.input.placer.isCandidate(cell, target, now) && this.input.placer.hasSeat(cell)
          )
        if (!hasRoom) {
          continue
        }
        try {
          const placed = await this.placeFresh(
            { ...fresh, region: target, epochFloor },
            { regionFull: true, spill: true }
          )
          if (placed) {
            this.tally.countSpill(region, target)
            return placed
          }
        } catch (error) {
          if (!(error instanceof ReservePaceError)) {
            throw error
          }
          if (!paced || error.retryAfterSeconds < paced.retryAfterSeconds) {
            paced = error
          }
        }
      }
      if (paced) {
        this.tally.counts.retries.paced += 1
        throw paced
      }
      return null
    }
  }

  private stickySeats(host: HostMemory, now: number) {
    return stickySeats(this.input, () => this.placementCells(), host, now)
  }

  // Rule set in reserve-rehome.ts; this finds the source and the target room, and books.
  private async rehome(fresh: FreshPlacement, now: number): Promise<RelayAssignment | null> {
    const { identity, region, host } = fresh
    const rehome = this.input.rehome
    if (!rehome?.enabled) {
      return null
    }
    const source = this.stickySeats(host, now).next().value
    if (!source?.placement.reserve || source.cell.region === region) {
      return null
    }
    const regionOf = (cellId: string) =>
      this.input.cells().find((entry) => entry.cellId === cellId)?.region
    const skip = rehome.admit({
      identity,
      sourceCellId: source.cell.cellId,
      sourceControls: source.state.reportedControls ?? 0,
      leaves: this.input.directory
        .recentlyLeftOf(identity.userId, identity.relayHostId, now)
        .map((leave) => ({
          region: regionOf(leave.cellId),
          closeCode: leave.closeCode,
          at: leave.at
        })),
      target: this.targetRoom(region, now),
      now
    })
    const record = this.tally.rehomeRecord(source.cell.region, region)
    if (skip) {
      record.skippedByRule[skip] = (record.skippedByRule[skip] ?? 0) + 1
      return null
    }
    let placed: RelayAssignment | null = null
    try {
      placed = await this.placeFresh(fresh, { regionFull: true, spill: true })
    } catch (error) {
      if (!(error instanceof ReservePaceError)) {
        throw error
      }
    }
    if (!placed) {
      rehome.refund(source.cell.cellId)
      record.skippedByRule['not-placed'] = (record.skippedByRule['not-placed'] ?? 0) + 1
      return null
    }
    rehome.recordMoved(identity, now)
    record.count += 1
    return placed
  }

  private targetRoom(region: RelayRegion, now: number): RehomeTargetRoom {
    const { placer } = this.input
    const candidates = this.placementCells().filter((cell) => placer.isCandidate(cell, region, now))
    return {
      free: candidates.reduce((sum, cell) => sum + placer.free(cell), 0),
      ceiling: candidates.reduce((sum, cell) => sum + (cell.ceiling ?? 0), 0),
      bookable: candidates.some((cell) => placer.hasSeat(cell) && placer.hasBudget(cell, now))
    }
  }

  // Same-cell/epoch rebind needs no booking or DB lock unless the restarted cell forgot its seat.
  private async stickyFromMemory(
    identity: AssignmentIdentity,
    host: HostMemory,
    now: number
  ): Promise<RelayAssignment | null> {
    for (const { epoch, forgotten, cell } of this.stickySeats(host, now)) {
      if (forgotten) {
        const answer = await this.input.client.reserve(cell, {
          ...identity,
          epoch,
          ttlMs: CELL_RESERVE_TTL_MS,
          sticky: true
        })
        this.tally.counts.stickyReserves += 1
        if (answer.outcome !== 'ok') {
          continue
        }
      }
      return {
        ...identity,
        cellId: cell.cellId,
        cellUrl: cell.cellUrl,
        assignmentEpoch: epoch,
        leaseExpiresAt: now + ASSIGNMENT_LIMITS.activityLeaseMs,
        region: cell.region
      }
    }
    return null
  }

  private async placeFresh(
    { identity, region, epochFloor, host }: FreshPlacement,
    {
      // The database lane found the region full: no share draw, and no other region.
      regionFull = false,
      // Caller owns spill/rehome accounting; no database lane follows, and pace may be disallowed.
      spill = false
    } = {}
  ): Promise<RelayAssignment | null> {
    const placements = this.placementCells()
    if (!regionFull && this.random() >= this.input.placer.reservePoolShare(placements, region)) {
      return null
    }
    const regions =
      regionFull || region === RELAY_DEFAULT_REGION ? [region] : [region, RELAY_DEFAULT_REGION]
    for (const target of regions) {
      const result = await this.input.placer.place({
        cells: placements,
        region: target,
        epoch: mintEpoch([epochFloor]),
        regionFull,
        reserve: async (cellId, epoch) => {
          const cell = this.input.cells().find((entry) => entry.cellId === cellId)
          if (!cell) {
            return { outcome: 'unreachable' }
          }
          const answer = await this.input.client.reserve(cell, {
            ...identity,
            epoch,
            ttlMs: CELL_RESERVE_TTL_MS
          })
          this.tally.countOutcome(answer.outcome)
          return answer
        }
      })
      this.tally.counts.calls += result.calls
      if (result.kind === 'placed') {
        this.tally.counts.placed += 1
        this.epochs.rememberBooking(identity, result.cellId, result.epoch)
        this.demotion.supersedeOlderSeats(identity, host.seats, result)
        const cell = this.input.cells().find((entry) => entry.cellId === result.cellId)!
        return {
          ...identity,
          cellId: cell.cellId,
          cellUrl: cell.cellUrl,
          assignmentEpoch: result.epoch,
          leaseExpiresAt: this.now() + ASSIGNMENT_LIMITS.activityLeaseMs,
          region: cell.region
        }
      }
      if (result.kind === 'pace') {
        if (!spill) {
          this.tally.counts.retries.paced += 1
        }
        throw new ReservePaceError(result.retryAfterSeconds, host.drainedFrom !== undefined)
      }
      // Database cells in this region take it; a region with none spills as today.
      const hasDatabaseCells = placements.some(
        (cell) => !cell.reserve && cell.region === target && cell.general && !cell.draining
      )
      if (hasDatabaseCells) {
        break
      }
    }
    if (!spill) {
      this.tally.counts.database += 1
    }
    return null
  }

  // Never changes an answer: books nothing, and returns null so today's path places.
  private async dryRun(identity: AssignmentIdentity, region: RelayRegion): Promise<null> {
    const placements = this.placementCells(true)
    const cell = this.input.placer.pick(placements, region, new Set())
    const target = cell && this.input.cells().find((entry) => entry.cellId === cell.cellId)
    if (!target) {
      return null
    }
    // The map's free room at pick time; pick only returns a cell with a ceiling.
    const freeShare = cell.ceiling ? this.input.placer.free(cell) / cell.ceiling : 0
    const startedAt = performance.now()
    void this.input.client
      .reserve(target, { ...identity, epoch: 1, ttlMs: CELL_RESERVE_TTL_MS }, true)
      .then((answer) => {
        const elapsedMs = performance.now() - startedAt
        this.tally.countDryRun({
          cellId: cell.cellId,
          outcome: answer.outcome,
          freeShare,
          elapsedMs
        })
      })
      .catch(() => undefined)
    return null
  }

  // The row epoch the ledger reconcile taught this director for the host, or 0; the relay edge
  // mints above it.
  rowEpochFloor(identity: AssignmentIdentity): number {
    return this.epochs.rowFloor(identity, this.now()) ?? 0
  }

  // The ledger reconcile demoted this host's seat behind (or level with) a row at `epoch`.
  raiseEpochFloor(identity: AssignmentIdentity, epoch: number): void {
    this.epochs.raiseRowFloor(identity, epoch, this.now())
  }

  // False: no such cell listed.
  demoteSeat(seat: DemotedSeat, via: DemoteVia): boolean {
    return this.demotion.demote(seat, via)
  }

  supersedeOutranked(seat: OutrankedSeat): void {
    this.demotion.supersedeOutranked(seat)
  }
}
