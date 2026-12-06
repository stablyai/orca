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

export const STICKY_VERIFY_LOG_INTERVAL_MS = 60_000

export class StickyVerifyCounters {
  private counts = new Map<StickyVerifyOutcome, number>()
  private windowStart: number | null = null

  constructor(
    private readonly now: () => number,
    private readonly log: (line: string) => void = (line) => console.warn(line)
  ) {}

  record(outcome: StickyVerifyOutcome): void {
    const now = this.now()
    this.windowStart ??= now
    if (now - this.windowStart >= STICKY_VERIFY_LOG_INTERVAL_MS) {
      this.flush(now)
    }
    this.counts.set(outcome, (this.counts.get(outcome) ?? 0) + 1)
  }

  private flush(now: number): void {
    const line: Record<string, string | number> = { event: 'orca_relay_edge_sticky_verify' }
    for (const outcome of STICKY_VERIFY_OUTCOMES) { line[outcome] = this.counts.get(outcome) ?? 0 }
    this.log(JSON.stringify(line))
    this.counts = new Map()
    this.windowStart = now
  }
}
