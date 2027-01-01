import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import type { ShadowSeatDirectory } from '../../cell/seats/shadow-seat-directory.js'
import type { AssignmentIdentity, RelayAssignment } from '../assignment-types.js'
import { hostKey } from '../../cell/seats/shadow-seat.js'
import type { RehomeSkip } from './reserve-rehome.js'

const SUMMARY_INTERVAL_MS = 60_000
// A dry-run `full` while the map showed more free room than this share of the ceiling is `fullWithRoom`.
const DRY_RUN_ROOM_BOUND = 0.01

type PlacementSummary = {
  sticky: number
  stickyReserves: number
  placed: number
  // Placements the database lane would have sent out of the region.
  regionKept: number
  // Reserve bookings after the database lane found no cell anywhere, and by region pair.
  spill: number
  spills: Record<string, number>
  // Rehome on reconnect, by region pair: moves, and why an eligible host was not moved.
  rehomes: Record<string, RehomeRecord>
  calls: number
  database: number
  supersedes: number
  // Reserve-lane placements of hosts re-asking off a draining cell, keyed by that cell.
  drainReplaced: Record<string, number>
  outcomes: Record<string, number>
  retries: { mapIncomplete: number; database: number; paced: number }
  dryRun: {
    outcomes: Record<string, number>
    latenciesMs: number[]
    // Keyed by the picked cell, so bounded by the fleet.
    cells: Record<string, DryRunCellSummary>
  }
}

type RehomeRecord = { count: number; skippedByRule: Partial<Record<RehomeSkip, number>> }

type DryRunCellSummary = {
  outcomes: Record<string, number>
  fullWithRoom: number
  // Lowest map free share (of the ceiling) among this cell's `full` refusals.
  minFullFreeShare: number | null
}

function emptySummary(): PlacementSummary {
  return {
    sticky: 0,
    stickyReserves: 0,
    placed: 0,
    regionKept: 0,
    spill: 0,
    spills: {},
    rehomes: {},
    calls: 0,
    database: 0,
    supersedes: 0,
    drainReplaced: Object.create(null),
    outcomes: {},
    retries: { mapIncomplete: 0, database: 0, paced: 0 },
    dryRun: { outcomes: {}, latenciesMs: [], cells: Object.create(null) }
  }
}

// Counts what reserve placement did, and logs and restarts the counts once a minute.
export class ReservePlacementTally {
  // Replaced at each flush: read it again after an await. Only a rehome keeps its record across one.
  counts: PlacementSummary = emptySummary()
  // Hosts already counted off each drained cell, for that cell incarnation's drain.
  private readonly drainCounted = new Map<
    string,
    { incarnation: string | undefined; hosts: Set<string> }
  >()

  constructor(
    private readonly directory: ShadowSeatDirectory,
    private readonly log: (line: string) => void,
    private flushedAt: number
  ) {}

  countOutcome(outcome: string): void {
    increment(this.counts.outcomes, outcome)
  }

  countSpill(fromRegion: RelayRegion, toRegion: RelayRegion): void {
    this.counts.spill += 1
    increment(this.counts.spills, `${fromRegion}>${toRegion}`)
  }

  rehomeRecord(fromRegion: RelayRegion, toRegion: RelayRegion): RehomeRecord {
    const key = `${fromRegion}>${toRegion}`
    const record = this.counts.rehomes[key] ?? { count: 0, skippedByRule: {} }
    this.counts.rehomes[key] = record
    return record
  }

  // Count reserve answers once per host/drain; database replacements log separately and the canary sums both, so duplicates inflate success.
  countDrainReplaced(
    identity: AssignmentIdentity,
    fromCellId: string,
    placed: RelayAssignment
  ): void {
    const incarnation = this.directory.cellState(fromCellId)?.incarnation
    let counted = this.drainCounted.get(fromCellId)
    if (!counted || counted.incarnation !== incarnation) {
      counted = { incarnation, hosts: new Set() }
      this.drainCounted.set(fromCellId, counted)
    }
    const key = hostKey(identity.userId, identity.relayHostId)
    if (counted.hosts.has(key)) {
      return
    }
    counted.hosts.add(key)
    increment(this.counts.drainReplaced, fromCellId)
    this.log(
      JSON.stringify({
        event: 'orca_relay_reserve_drain_replaced',
        fromCellId,
        toCellId: placed.cellId,
        region: placed.region
      })
    )
  }

  // freeShare: the picked cell's free share of its ceiling in the map, at pick time.
  countDryRun(answer: {
    cellId: string
    outcome: string
    freeShare: number
    elapsedMs: number
  }): void {
    const { cellId, outcome, freeShare, elapsedMs } = answer
    const { dryRun } = this.counts
    increment(dryRun.outcomes, outcome)
    dryRun.latenciesMs.push(elapsedMs)
    const cell = dryRun.cells[cellId] ?? { outcomes: {}, fullWithRoom: 0, minFullFreeShare: null }
    dryRun.cells[cellId] = cell
    increment(cell.outcomes, outcome)
    if (outcome === 'full') {
      if (freeShare > DRY_RUN_ROOM_BOUND) {
        cell.fullWithRoom += 1
      }
      cell.minFullFreeShare = Math.min(cell.minFullFreeShare ?? 1, freeShare)
    }
  }

  flushIfDue(now: number, mode: string): void {
    if (now - this.flushedAt < SUMMARY_INTERVAL_MS) {
      return
    }
    this.flushedAt = now
    this.forgetEndedDrains()
    const { latenciesMs, outcomes, cells } = this.counts.dryRun
    latenciesMs.sort((left, right) => left - right)
    const { spills, rehomes, ...counts } = this.counts
    this.log(
      JSON.stringify({
        event: 'orca_relay_reserve_placement_summary',
        mode,
        ...counts,
        dryRun: {
          outcomes,
          count: latenciesMs.length,
          p50Ms: percentile(latenciesMs, 0.5),
          p99Ms: percentile(latenciesMs, 0.99),
          cells
        }
      })
    )
    for (const [key, count] of Object.entries(spills)) {
      const [fromRegion, toRegion] = key.split('>')
      this.log(JSON.stringify({ event: 'orca_relay_reserve_spill', fromRegion, toRegion, count }))
    }
    for (const [key, record] of Object.entries(rehomes)) {
      const [fromRegion, toRegion] = key.split('>')
      this.log(
        JSON.stringify({ event: 'orca_relay_reserve_rehome', fromRegion, toRegion, ...record })
      )
    }
    this.counts = emptySummary()
  }

  // A drain ends when the cell stops reporting it or restarts; its next drain counts afresh.
  private forgetEndedDrains(): void {
    for (const [cellId, counted] of this.drainCounted) {
      const state = this.directory.cellState(cellId)
      if (!state || state.draining === false || state.incarnation !== counted.incarnation) {
        this.drainCounted.delete(cellId)
      }
    }
  }
}

function increment(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1
}

function percentile(sorted: readonly number[], share: number): number | null {
  return sorted.length === 0
    ? null
    : Math.round(sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]!)
}
