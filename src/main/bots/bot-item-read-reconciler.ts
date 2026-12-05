// Moves a bot's read cursor later when a read-state call could not get a consistent snapshot and applied its
// marks without one. One entry per bot and person (the owner, or a teammate) at most; each try is a visit (no marks), capped at an older client's
// explicit cursor when every call it stands for sent one. A try that collides, or applies below a cap a call
// widened while it ran, is retried with backoff (250 ms doubling to 8 s: 6 tries, 15,750 ms of timer delay), then
// dropped: the next visit or mark recomputes.

/** What one try did: applied on a snapshot, collided with item writes again, or stopped between steps. */
export type BotItemReadReconcileOutcome = 'applied' | 'collided' | 'stopped'

type Entry = {
  /** The explicit cursor the visit stops at; undefined: the watermark. */
  cap: number | undefined
  attempt: number
  timer: ReturnType<typeof setTimeout> | null
  cancelled: boolean
}

const FIRST_DELAY_MS = 250
const MAX_ATTEMPTS = 6

export class BotItemReadReconciler {
  private readonly entries = new Map<string, Entry>()
  private stopped = false

  constructor(
    /** One visit-form edit, stopping at `cap` when set; `alive` is false once this try was settled, cancelled or
     *  stopped. */
    private readonly attempt: (
      botId: string,
      cap: number | undefined,
      alive: () => boolean
    ) => Promise<BotItemReadReconcileOutcome>,
    private readonly warn: (error: unknown) => void = () => {}
  ) {}

  /** Coalesced: a bot already waiting keeps its timer and its count, its cap raised to cover this call too. */
  schedule(botId: string, cap: number | undefined): void {
    if (this.stopped) {
      return
    }
    const waiting = this.entries.get(botId)
    if (waiting) {
      waiting.cap = widerCap(waiting.cap, cap)
      return
    }
    const entry: Entry = {
      cap,
      attempt: 0,
      timer: null,
      cancelled: false
    }
    this.entries.set(botId, entry)
    this.arm(botId, entry)
  }

  /** A snapshot-based edit landed for the bot, capped at `cap`: nothing is left to reconcile unless the bot waits
   *  for a cursor past that cap. */
  settle(botId: string, cap: number | undefined): void {
    const entry = this.entries.get(botId)
    if (entry && covers(cap, entry.cap)) {
      this.retire(botId, entry)
    }
  }

  /** The bot was deleted. */
  cancel(botId: string): void {
    const entry = this.entries.get(botId)
    if (entry) {
      this.retire(botId, entry)
    }
  }

  /** Every entry whose key `matches` ends, as `cancel` ends one. */
  cancelWhere(matches: (key: string) => boolean): void {
    for (const [key, entry] of this.entries) {
      if (matches(key)) {
        this.retire(key, entry)
      }
    }
  }

  /** The items store closed or the runtime stopped: nothing runs again, even a try already under way. */
  stop(): void {
    this.stopped = true
    for (const [botId, entry] of this.entries) {
      this.retire(botId, entry)
    }
  }

  /** Bots waiting for a reconcile. */
  get pending(): number {
    return this.entries.size
  }

  private retire(botId: string, entry: Entry): void {
    entry.cancelled = true
    if (entry.timer !== null) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    if (this.entries.get(botId) === entry) {
      this.entries.delete(botId)
    }
  }

  private isCurrent(botId: string, entry: Entry): boolean {
    return this.entries.get(botId) === entry && !entry.cancelled && !this.stopped
  }

  private arm(botId: string, entry: Entry): void {
    const timer = setTimeout(
      () => void this.fire(botId, entry),
      FIRST_DELAY_MS * 2 ** entry.attempt
    )
    // A pending reconcile never keeps the process alive.
    timer.unref?.()
    entry.timer = timer
  }

  private async fire(botId: string, entry: Entry): Promise<void> {
    entry.timer = null
    if (!this.isCurrent(botId, entry)) {
      return
    }
    // A call scheduled while this try runs can widen the entry's cap past the one tried.
    const tried = entry.cap
    let outcome: BotItemReadReconcileOutcome
    try {
      outcome = await this.attempt(botId, tried, () => this.isCurrent(botId, entry))
    } catch (error) {
      // A bot gone or a store that can't answer: the next visit or mark recomputes.
      this.warn(error)
      if (this.isCurrent(botId, entry)) {
        this.entries.delete(botId)
      }
      return
    }
    // Settled, cancelled or stopped while it ran: that owner already handled the entry, or a newer one replaced it.
    if (!this.isCurrent(botId, entry)) {
      return
    }
    if (outcome === 'stopped' || (outcome === 'applied' && covers(tried, entry.cap))) {
      this.entries.delete(botId)
      return
    }
    entry.attempt += 1
    if (entry.attempt >= MAX_ATTEMPTS) {
      this.entries.delete(botId)
      return
    }
    this.arm(botId, entry)
  }
}

/** The later of two cursor caps; undefined (the watermark) is past any. */
function widerCap(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined || b === undefined ? undefined : Math.max(a, b)
}

/** True when a cursor edit capped at `done` also does what one capped at `wanted` would. */
function covers(done: number | undefined, wanted: number | undefined): boolean {
  return widerCap(done, wanted) === done
}
