import type { RehomeSkip } from './reserve-rehome.js'

export type PlacementSummary = {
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

export type RehomeRecord = { count: number; skippedByRule: Partial<Record<RehomeSkip, number>> }

type DryRunCellSummary = {
  outcomes: Record<string, number>
  fullWithRoom: number
  // Lowest map free share (of the ceiling) among this cell's `full` refusals.
  minFullFreeShare: number | null
}

export function emptySummary(): PlacementSummary {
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
