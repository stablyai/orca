type TerminalGestureInputBucket = {
  tokens: number
  lastRefillMs: number
}

export type TerminalGestureInputQueue = {
  bytes: string
  sequenceCount: number
  timer: ReturnType<typeof setTimeout> | null
  lastUpdatedMs: number
}

/** Swipes and wheel turns on their way to each terminal, by handle. */
export class TerminalGestureQueues {
  readonly buckets = new Map<string, TerminalGestureInputBucket>()
  readonly queues = new Map<string, TerminalGestureInputQueue>()
  readonly inFlight = new Set<string>()

  /** Drops what waits for every terminal; how fast each may send stays counted. */
  clear(): void {
    for (const queued of this.queues.values()) {
      if (queued.timer) {
        clearTimeout(queued.timer)
      }
    }
    this.queues.clear()
    this.inFlight.clear()
  }

  /** The terminal's view is gone. */
  forget(handle: string): void {
    this.buckets.delete(handle)
    const queued = this.queues.get(handle)
    if (queued?.timer) {
      clearTimeout(queued.timer)
    }
    this.queues.delete(handle)
    this.inFlight.delete(handle)
  }
}
