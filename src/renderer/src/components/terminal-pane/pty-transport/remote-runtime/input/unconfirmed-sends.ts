/** Follows input sent by RPC: it bypasses the ack journal, so a failed send is lost and a pending one may be. */
export class UnconfirmedSends {
  private readonly inFlightByHandle = new Map<string, number>()
  private readonly typingInFlight = new Set<symbol>()
  private typingFailed = false
  private fallbacksInFlight = 0
  private fallbackRefused = false

  /** Why: an unanswered send can still come back terminal_handle_stale, so its handle is not yet safe to reuse. */
  isWaitingOn(handle: string): boolean {
    return this.inFlightByHandle.has(handle)
  }

  track<T>(handle: string, request: Promise<T>): Promise<T> {
    this.inFlightByHandle.set(handle, (this.inFlightByHandle.get(handle) ?? 0) + 1)
    return request.finally(() => {
      const remaining = (this.inFlightByHandle.get(handle) ?? 1) - 1
      if (remaining > 0) {
        this.inFlightByHandle.set(handle, remaining)
      } else {
        this.inFlightByHandle.delete(handle)
      }
    })
  }

  /** Like `track`, for input whose loss the user must hear about. */
  async trackTyping<T>(handle: string, request: Promise<T>): Promise<T> {
    const send = this.track(handle, request)
    const id = Symbol('typing')
    this.typingInFlight.add(id)
    try {
      const result = await send
      this.typingInFlight.delete(id)
      return result
    } catch (error) {
      // Why only if still listed: a replacement meanwhile has already reported it.
      if (this.typingInFlight.delete(id)) {
        this.typingFailed = true
      }
      throw error
    }
  }

  /** Whether typing may have been lost since the last call; each loss is reported once. */
  takePossiblyLost(): boolean {
    const possiblyLost = this.typingFailed || this.typingInFlight.size > 0
    this.typingFailed = false
    this.typingInFlight.clear()
    return possiblyLost
  }

  /** A fallback send replaces a stream write; a remount must disclose one that is pending or was refused. */
  get hasUndeliveredFallback(): boolean {
    return this.fallbacksInFlight > 0 || this.fallbackRefused
  }

  beginFallback(): void {
    this.fallbacksInFlight += 1
  }

  endFallback(): void {
    this.fallbacksInFlight -= 1
  }

  noteFallbackAnswer(accepted: boolean): void {
    this.fallbackRefused = !accepted
  }
}
