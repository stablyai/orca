// Outcomes of the sticky check against the edge (EdgeAssignments, ORCA_RELAY_EDGE_STICKY_VERIFY),
// logged as aggregates only: one line per minute per director, no host or account ids.
export const STICKY_VERIFY_OUTCOMES = [
  'unchanged',
  'applied',
  'reclaim_wipe',
  'live_other_skip',
  'leave_skip',
  'budget_skip',
  'edge_unreachable'
] as const
export type StickyVerifyOutcome = (typeof STICKY_VERIFY_OUTCOMES)[number]

// Regionless asks judged by the host's recorded region because its cell is draining
// (ORCA_RELAY_EDGE_REGIONLESS_DRAIN_COHORT): judged, then one of moved (onto the edge),
// not_in_cohort (answered as before), deferred_* (the move did not happen on this ask, by
// EdgeMoveDeferredError reason; the host is answered as before) or busy (503, retried).
export const REGIONLESS_DRAIN_COHORT_OUTCOMES = [
  'judged',
  'moved',
  'not_in_cohort',
  'deferred_units_held',
  'deferred_push_failed',
  'deferred_edge_busy',
  'deferred_not_draining',
  'busy'
] as const
export type RegionlessDrainCohortOutcome = (typeof REGIONLESS_DRAIN_COHORT_OUTCOMES)[number]

// Regionless asks of hosts with no assignment row, or whose row is on a general GCE cell, judged by
// a region (ORCA_RELAY_EDGE_REGIONLESS_GENERAL_COHORT): judged (judged_no_row: of those, with no
// row), then one of moved (onto the edge), not_in_cohort (answered as before), deferred_* (the
// move did not happen on this ask, by EdgeMoveDeferredError reason: edge_busy is this director's
// locked push cap; the host is answered by today's GCE path) or busy (another director holds the
// row, or a transient database error: 503, retried). unknown_country / unmapped_country: a host
// with no recorded preference whose ask's country is unknown, or not in
// regionlessGeneralCountryRegions: not judged, placed as before.
export const REGIONLESS_GENERAL_COHORT_OUTCOMES = [
  'judged',
  'judged_no_row',
  'unknown_country',
  'unmapped_country',
  'moved',
  'not_in_cohort',
  'deferred_units_held',
  'deferred_push_failed',
  'deferred_edge_busy',
  'deferred_not_general',
  'busy'
] as const
export type RegionlessGeneralCohortOutcome = (typeof REGIONLESS_GENERAL_COHORT_OUTCOMES)[number]

export const STICKY_VERIFY_LOG_INTERVAL_MS = 60_000

// One aggregate line per minute per director (`event` with a count per outcome), written at the
// first record after the minute ends, or (once started) by a timer, so a quiet minute's counts are
// not held until the next record. Nothing is logged for a window with no records.
class MinuteOutcomeCounters<Outcome extends string> {
  private counts = new Map<Outcome, number>()
  private windowStart: number | null = null
  private timer: ReturnType<typeof setInterval> | undefined

  constructor(
    private readonly event: string,
    private readonly outcomes: readonly Outcome[],
    private readonly now: () => number,
    private readonly log: (line: string) => void
  ) {}

  record(outcome: Outcome): void {
    const now = this.now()
    this.windowStart ??= now
    if (now - this.windowStart >= STICKY_VERIFY_LOG_INTERVAL_MS) {
      this.flush(now)
    }
    this.counts.set(outcome, (this.counts.get(outcome) ?? 0) + 1)
  }

  start(intervalMs = STICKY_VERIFY_LOG_INTERVAL_MS): void {
    if (this.timer) { return }
    this.timer = setInterval(() => this.flushIfDue(), intervalMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) { clearInterval(this.timer) }
    this.timer = undefined
  }

  flushIfDue(): void {
    const now = this.now()
    if (this.windowStart === null || now - this.windowStart < STICKY_VERIFY_LOG_INTERVAL_MS) { return }
    if (this.counts.size === 0) {
      this.windowStart = null
      return
    }
    this.flush(now)
    // The next window starts at its first record.
    this.windowStart = null
  }

  private flush(now: number): void {
    const line: Record<string, string | number> = { event: this.event }
    for (const outcome of this.outcomes) { line[outcome] = this.counts.get(outcome) ?? 0 }
    this.log(JSON.stringify(line))
    this.counts = new Map()
    this.windowStart = now
  }
}

export class StickyVerifyCounters extends MinuteOutcomeCounters<StickyVerifyOutcome> {
  constructor(now: () => number, log: (line: string) => void = (line) => console.warn(line)) {
    super('orca_relay_edge_sticky_verify', STICKY_VERIFY_OUTCOMES, now, log)
  }
}

export class RegionlessDrainCohortCounters extends MinuteOutcomeCounters<RegionlessDrainCohortOutcome> {
  constructor(now: () => number, log: (line: string) => void = (line) => console.warn(line)) {
    super('orca_relay_edge_regionless_drain_cohort', REGIONLESS_DRAIN_COHORT_OUTCOMES, now, log)
  }
}

export class RegionlessGeneralCohortCounters extends MinuteOutcomeCounters<RegionlessGeneralCohortOutcome> {
  constructor(now: () => number, log: (line: string) => void = (line) => console.warn(line)) {
    super('orca_relay_edge_regionless_general_cohort', REGIONLESS_GENERAL_COHORT_OUTCOMES, now, log)
  }
}
