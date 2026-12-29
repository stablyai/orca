// When each app's owed replies are tried again: soon after a passing failure, ever less often while Lark refuses them.
const RETRY_BASE_MS = 1_000
const RETRY_MAX_MS = 30_000
// A refused try still calls Lark, whose monthly API quota per app is small.
const REFUSED_RETRY_MAX_MS = 30 * 60_000

export class LarkOutboxRetry {
  private readonly drain: (appId: string) => void
  private readonly baseMs: number
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly attempts = new Map<string, number>()
  // Apps whose armed retry is only for lasting refusals; a new refusal or other failure replaces it.
  private readonly refusedOnly = new Set<string>()
  private readonly refusedAttempts = new Map<string, number>()
  private readonly refusedReplies = new Map<string, Set<string>>()
  private readonly perApp = [
    this.timers,
    this.attempts,
    this.refusedOnly,
    this.refusedAttempts,
    this.refusedReplies
  ]

  constructor(drain: (appId: string) => void, baseMs = RETRY_BASE_MS) {
    this.drain = drain
    this.baseMs = baseMs
  }

  stop(): void {
    this.timers.forEach((timer) => clearTimeout(timer))
    this.perApp.forEach((m) => m.clear())
  }

  clearApp(appId: string): void {
    clearTimeout(this.timers.get(appId))
    this.perApp.forEach((m) => m.delete(appId))
  }

  /** Starts the slow backoff over for a reply not refused before, so an older one can't hold it up. */
  noteRefused(appId: string, deliveryId: string): void {
    const replies = this.refusedReplies.get(appId) ?? new Set()
    if (!replies.has(deliveryId)) {
      this.refusedReplies.set(appId, replies.add(deliveryId))
      this.refusedAttempts.delete(appId)
    }
  }

  noteAllSent(appId: string): void {
    this.attempts.delete(appId)
    this.refusedAttempts.delete(appId)
    this.refusedReplies.delete(appId)
  }

  schedule(appId: string, onlyRefused = false): void {
    const backingOff = onlyRefused && this.refusedAttempts.has(appId)
    if (this.timers.has(appId) && (backingOff || !this.refusedOnly.has(appId))) {
      return
    }
    const attempts = onlyRefused ? this.refusedAttempts : this.attempts
    const maxMs = onlyRefused ? REFUSED_RETRY_MAX_MS : RETRY_MAX_MS
    const attempt = attempts.get(appId) ?? 0
    attempts.set(appId, attempt + 1)
    this.arm(appId, Math.min(maxMs, this.baseMs * 2 ** attempt))
    if (onlyRefused) {
      this.refusedOnly.add(appId)
    }
  }

  /** Replaces any waiting retry. */
  arm(appId: string, delayMs: number, onFire?: () => void): void {
    clearTimeout(this.timers.get(appId))
    this.refusedOnly.delete(appId)
    const timer = setTimeout(() => {
      this.timers.delete(appId)
      onFire?.()
      this.drain(appId)
    }, delayMs)
    timer.unref?.()
    this.timers.set(appId, timer)
  }
}
