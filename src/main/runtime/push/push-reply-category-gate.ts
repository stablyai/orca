const POSITIVE_TTL_MS = 6 * 60 * 60 * 1000
const NEGATIVE_TTL_MS = 60 * 1000

export class PushReplyCategoryGate {
  private cached: { allowed: boolean; until: number } | null = null
  private pending: Promise<void> | null = null
  private generation = 0

  constructor(
    private readonly probe: () => Promise<boolean>,
    private readonly now = Date.now
  ) {
    this.refresh()
  }

  allows(): boolean {
    return this.cached?.allowed === true && this.cached.until > this.now()
  }

  /** A gateway that rejected the reply fields must not keep them on later alerts. */
  refuse(): void {
    this.generation += 1
    this.cached = null
  }

  refresh(): void {
    if (this.pending || (this.cached && this.cached.until > this.now())) {
      return
    }
    const generation = this.generation
    this.pending = this.probe()
      .catch(() => false)
      .then((allowed) => {
        if (generation !== this.generation) {
          return
        }
        this.cached = { allowed, until: this.now() + (allowed ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS) }
      })
      .finally(() => {
        this.pending = null
      })
  }
}
