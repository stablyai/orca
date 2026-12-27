import { RetryAfterFloor } from '../../../network/retry-after-floor'

// Enforce the director's 5s host limit below all retry/reconcile paths, which can otherwise retry immediately.
const ASSIGN_MIN_INTERVAL_MS = 5_000
const ASSIGN_INTERVAL_JITTER_MS = 500
// Slice waits to honor raised deadlines and supersession promptly.
const ASSIGN_WAIT_SLICE_MS = 1_000
// Fail long Retry-After waits inline; pairing IPC cannot park for minutes, but scheduled retry retains the deadline.
const ASSIGN_MAX_INLINE_WAIT_MS = 15_000

export class RelayAssignAbortedError extends Error {
  constructor() {
    super('relay_assignment_aborted_stale')
  }
}

export class RelayAssignRateLimitedError extends Error {
  constructor(readonly retryAfterMs: number) {
    super('relay_assignment_rate_limited_locally')
  }
}

export function relayAssignRateKey(directorUrl: string, relayHostId: string): string {
  return `${directorUrl} ${relayHostId}`
}

export class RelayAssignRateGate {
  private readonly floors = new Map<string, RetryAfterFloor>()
  private readonly tails = new Map<string, Promise<void>>()

  get trackedKeyCount(): number {
    return this.floors.size
  }

  async reserve(key: string, isCurrent?: () => boolean): Promise<void> {
    const prior = this.tails.get(key)
    let release = (): void => {}
    const link = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = prior ? prior.then(() => link) : link
    this.tails.set(key, tail)
    let stale = false
    try {
      await prior
      // Recheck sibling Retry-After and caller currency each slice; stale callers cannot spend slots.
      for (;;) {
        stale = isCurrent ? !isCurrent() : false
        if (stale) {
          break
        }
        const waitMs = this.floors.get(key)?.remainingMs() ?? 0
        if (waitMs <= 0) {
          break
        }
        if (waitMs > ASSIGN_MAX_INLINE_WAIT_MS) {
          this.pruneExpired()
          throw new RelayAssignRateLimitedError(waitMs)
        }
        const sliceMs = Math.min(waitMs, ASSIGN_WAIT_SLICE_MS)
        await new Promise<void>((resolve) => setTimeout(resolve, sliceMs))
      }
      if (!stale) {
        this.book(key)
      }
      this.pruneExpired()
    } finally {
      release()
      if (this.tails.get(key) === tail) {
        this.tails.delete(key)
      }
    }
    if (stale) {
      throw new RelayAssignAbortedError()
    }
  }

  noteRetryAfter(key: string, retryAfterMs: number): void {
    if (retryAfterMs <= 0) {
      return
    }
    this.extend(key, retryAfterMs)
  }

  private book(key: string): void {
    this.extend(key, ASSIGN_MIN_INTERVAL_MS + Math.floor(Math.random() * ASSIGN_INTERVAL_JITTER_MS))
  }

  private extend(key: string, ms: number): void {
    const floor = this.floors.get(key) ?? new RetryAfterFloor()
    floor.extend(ms)
    this.floors.set(key, floor)
  }

  private pruneExpired(): void {
    for (const [key, floor] of this.floors) {
      if (floor.remainingMs() === 0) {
        this.floors.delete(key)
      }
    }
  }
}

// Every assign path shares this per-host booking interval.
export const sharedRelayAssignRateGate = new RelayAssignRateGate()
