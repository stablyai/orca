import {
  observePRReviewPosts,
  type PRReviewWatch,
  type ReviewScanDeps
} from './pr-review-observations'

export function orderPRWatchOutcome<T>(
  outcomes: Map<string, Promise<unknown>>,
  prKey: string,
  run: () => Promise<T>
): Promise<T> {
  const result = (outcomes.get(prKey) ?? Promise.resolve()).then(run)
  const settled = result
    .catch(() => {})
    .finally(() => {
      if (outcomes.get(prKey) === settled) {
        outcomes.delete(prKey)
      }
    })
  outcomes.set(prKey, settled)
  return result
}

/** Orders short storage and watch updates without holding the queue during GitHub reads. */
export function createPRWatchUpdateQueue(): (update: () => Promise<void>) => Promise<void> {
  let pending = Promise.resolve()
  return (update) => {
    const result = pending.then(update)
    pending = result.catch(() => {})
    return result
  }
}

export class PRReviewScanQueue {
  private readonly scans = new Map<string, Promise<unknown>>()
  private readonly newest = new Map<string, { watch: PRReviewWatch; settled: boolean }>()

  constructor(
    private readonly deps: ReviewScanDeps,
    private readonly now: () => number,
    private readonly windowMs: number,
    private readonly owe: (chatIds: string[]) => void
  ) {}

  isSettling(prKey: string, watch: PRReviewWatch): boolean {
    const scan = this.newest.get(prKey)
    return scan?.watch === watch && scan.settled
  }

  start(
    prKey: string,
    watch: PRReviewWatch,
    settled: boolean,
    active: () => PRReviewWatch | undefined,
    finish: (complete: boolean, isLatest: () => boolean) => Promise<void>
  ): Promise<void> {
    const existing = this.newest.get(prKey)
    if (existing?.watch === watch && existing.settled === settled) {
      return Promise.resolve()
    }
    const next = { watch, settled }
    this.newest.set(prKey, next)
    const isLatest = () => this.newest.get(prKey) === next
    return orderPRWatchOutcome(this.scans, prKey, async () => {
      if (!isLatest()) {
        return
      }
      try {
        const now = this.now()
        const complete =
          active() !== watch ||
          (await observePRReviewPosts(
            prKey,
            watch,
            settled,
            { now, since: now - this.windowMs },
            this.deps,
            () => active() !== undefined,
            this.owe
          ))
        if (settled && isLatest()) {
          await finish(complete, isLatest)
        }
      } finally {
        if (isLatest()) {
          this.newest.delete(prKey)
        }
      }
    })
  }
}
