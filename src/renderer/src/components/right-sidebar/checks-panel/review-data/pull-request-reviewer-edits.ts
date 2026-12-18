import type { HostedReviewReviewer } from '../../../../../../shared/rpc-contract/source-control/hosted-review-params'

/** A person by login, or a GitHub team by org/slug; the two never share a key. */
export type ReviewerKey = string
export function reviewerKey(reviewer: HostedReviewReviewer): ReviewerKey {
  return reviewer.kind === 'team'
    ? `team:${reviewer.combinedSlug.toLowerCase()}`
    : `user:${reviewer.login.toLowerCase()}`
}

function withRequested(reviewer: HostedReviewReviewer, requested: boolean): HostedReviewReviewer {
  return reviewer.kind === 'team' ? reviewer : { ...reviewer, requested }
}

export type ReviewerChange = { key: ReviewerKey; on: boolean; reviewer: HostedReviewReviewer }

/** The reviewers to show: the confirmed snapshot with queued and in-flight changes applied. */
export function applyReviewerChanges(
  confirmed: readonly HostedReviewReviewer[],
  changes: readonly ReviewerChange[]
): HostedReviewReviewer[] {
  const out = new Map(confirmed.map((r) => [reviewerKey(r), r]))
  for (const change of changes) {
    const known = out.get(change.key)
    if (change.on) {
      out.set(change.key, withRequested(known ?? change.reviewer, true))
    } else if (known && known.state != null) {
      // Someone who reviewed stays listed with their badge; only the request goes.
      out.set(change.key, withRequested(known, false))
    } else {
      out.delete(change.key)
    }
  }
  return [...out.values()]
}

/**
 * One review's reviewer requests: each check or uncheck is one write, sent strictly one at a
 * time against the review it was made on. The change shows at once; a refused write drops only
 * that change and offers Retry. Only current requests can be removed; a submitted review stays.
 */
export class PullRequestReviewerEdits {
  private pending: ReviewerChange[] = []
  // Written changes stay shown until a fresh snapshot (rebase) includes them.
  private settled: ReviewerChange[] = []
  private running = false
  private disposed = false

  constructor(
    private deps: {
      write: (change: ReviewerChange) => Promise<void>
      /** Hands over the pending changes and who is being written, so the owner keeps them in React state. */
      onChange: (state: { changes: ReviewerChange[]; sending: ReviewerKey[] }) => void
      onSettled: () => void
      onFailed: (retry: () => void, failure: { message: string | null; errorCode?: string }) => void
      /** Current access; a Retry offered earlier does nothing once the change is no longer allowed. */
      canRetry?: (change: ReviewerChange) => boolean
    }
  ) {}

  setHandlers(handlers: Pick<typeof this.deps, 'onSettled' | 'onFailed' | 'canRetry'>): void {
    this.deps = { ...this.deps, ...handlers }
  }

  /** Written, queued and in-flight changes, as a new array the owner can keep in React state. */
  changes(): ReviewerChange[] {
    return [...this.settled, ...this.pending]
  }

  view(confirmed: readonly HostedReviewReviewer[]): HostedReviewReviewer[] {
    return applyReviewerChanges(confirmed, this.changes())
  }

  /** A fresh snapshot arrived; it already reflects every written change. */
  rebase(): void {
    if (this.settled.length) {
      this.settled = []
      this.notify()
    }
  }

  private notify(): void {
    this.deps.onChange({ changes: this.changes(), sending: this.pending.map((c) => c.key) })
  }

  toggle(reviewer: HostedReviewReviewer, shown: readonly HostedReviewReviewer[]): void {
    if (this.disposed) {
      return
    }
    const key = reviewerKey(reviewer)
    const current = shown.find((r) => reviewerKey(r) === key)
    // A submitted review can't be withdrawn by its author or anyone else.
    if (current && !current.requested && current.state != null) {
      return
    }
    this.pending.push({ key, on: !current?.requested, reviewer })
    this.notify()
    void this.drain()
  }

  private async drain(): Promise<void> {
    if (this.running) {
      return
    }
    this.running = true
    while (this.pending.length) {
      const change = this.pending[0]
      let written = false
      try {
        await this.deps.write(change)
        written = true
      } catch (error) {
        if (!this.disposed) {
          this.deps.onFailed(() => this.retry(change), {
            message: error instanceof Error ? error.message : null,
            errorCode:
              error &&
              typeof error === 'object' &&
              typeof Reflect.get(error, 'errorCode') === 'string'
                ? String(Reflect.get(error, 'errorCode'))
                : undefined
          })
        }
      }
      this.pending.shift()
      if (written) {
        this.settled.push(change)
      }
      if (!this.disposed) {
        this.notify()
      }
    }
    this.running = false
    if (!this.disposed) {
      this.deps.onSettled()
    }
  }

  private retry(change: ReviewerChange): void {
    if (
      this.disposed ||
      this.pending.some((c) => c.key === change.key) ||
      this.deps.canRetry?.(change) === false
    ) {
      return
    }
    this.pending.push(change)
    this.notify()
    void this.drain()
  }

  mount(): void {
    this.disposed = false
  }

  /** Leaving the page: queued writes still reach this review, but no reply touches the next one. */
  dispose(): void {
    this.disposed = true
  }
}
