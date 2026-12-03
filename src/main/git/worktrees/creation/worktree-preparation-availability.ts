import { WORKTREE_CREATE_PREPARATION_TTL_MS } from '../worktree-operation-options'

// A checkout that took minutes of disk work to write is worth holding longer than one that took seconds.
const IDLE_WINDOW_BUILD_MULTIPLE = 20
const MAX_IDLE_WINDOW_MS = 30 * 60_000

/** How long a ready checkout stays armed, and how far apart claims may be to keep a replacement building. */
export function preparedCheckoutIdleWindowMs(buildMs: number): number {
  return Math.min(
    MAX_IDLE_WINDOW_MS,
    Math.max(WORKTREE_CREATE_PREPARATION_TTL_MS, buildMs * IDLE_WINDOW_BUILD_MULTIPLE)
  )
}

/** Unclaimed availability: the first build runs to its work budget, then the idle window starts once, at ready. */
export class PreparedCheckoutAvailability {
  private readonly createdAt = Date.now()
  private availableUntil = this.createdAt + WORKTREE_CREATE_PREPARATION_TTL_MS
  private settled = false

  get until(): number {
    return this.availableUntil
  }

  /** The idle window must not abort a build that is still writing the checkout. */
  building(workUntil: number): void {
    if (!this.settled) {
      this.availableUntil = Math.max(this.availableUntil, workUntil)
    }
  }

  /** Tip refreshes reach here too; only the first build starts the window, so its lifetime stays bounded. */
  ready(): void {
    if (this.settled) {
      return
    }
    this.settled = true
    const now = Date.now()
    this.availableUntil = now + preparedCheckoutIdleWindowMs(now - this.createdAt)
  }
}
