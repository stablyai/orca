const FREE_REATTACHES = 2
// Flap timing is separate from recovery duration; only quick same-handle ends pay growing backoff, not later reveals (#27178).
const FLAP_WINDOW_MS = 10_000
// Why: a flapping handle the host still reports ready is reattached ever more slowly before it is fenced.
const FLAP_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000] as const

/** Counts how often a stream ended right after the pane reattached to the same handle. */
export class SameHandleFlaps {
  private handle: string | null = null
  private reattaches = 0
  private reattachedAt: number | null = null

  record(handle: string): void {
    if (this.handle !== handle) {
      this.handle = handle
      this.reattaches = 0
    }
    this.reattaches += 1
    this.reattachedAt = Date.now()
  }

  /** Null: stop reattaching and wait for a replacement (#27178). Also starts the count over when this end is no quick flap. */
  delayFor(handle: string): number | null {
    if (
      this.handle !== handle ||
      this.reattachedAt === null ||
      Date.now() - this.reattachedAt >= FLAP_WINDOW_MS
    ) {
      this.reset()
      return 0
    }
    const flaps = this.reattaches - FREE_REATTACHES
    return flaps < 0 ? 0 : (FLAP_DELAYS_MS[flaps] ?? null)
  }

  reset(): void {
    this.handle = null
    this.reattaches = 0
    this.reattachedAt = null
  }
}
