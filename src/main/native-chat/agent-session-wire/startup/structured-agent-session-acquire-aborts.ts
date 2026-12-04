export class StructuredAgentSessionAcquireAborts {
  constructor(private readonly workChanged?: (sessionId: string) => void) {}

  has(sessionId: string): boolean {
    const waits = this.inFlight.get(sessionId)
    if (!waits) {
      return false
    }
    for (const wait of waits) {
      if (wait.trackActivity) {
        return true
      }
    }
    return false
  }
  private readonly inFlight = new Map<
    string,
    Set<{
      controller: AbortController
      handover: boolean
      goal: boolean
      trackActivity: boolean
      bound?: () => boolean
    }>
  >()
  /** Starts admitted after quit must begin aborted. */
  private quitReason: Error | null = null

  /** End each handle when its own wait settles. */
  begin(
    sessionId: string,
    handover = false,
    goal = false,
    bound?: () => boolean,
    trackActivity = true
  ): { signal: AbortSignal; abort: () => void; end: () => void } {
    const controller = new AbortController()
    if (this.quitReason) {
      controller.abort(this.quitReason)
    }
    const waits =
      this.inFlight.get(sessionId) ??
      new Set<{
        controller: AbortController
        handover: boolean
        goal: boolean
        trackActivity: boolean
        bound?: () => boolean
      }>()
    const active = { controller, handover, goal, trackActivity, bound }
    waits.add(active)
    this.inFlight.set(sessionId, waits)
    if (trackActivity) {
      this.workChanged?.(sessionId)
    }
    return {
      signal: controller.signal,
      abort: () => controller.abort(new Error('stopped while starting')),
      end: () => {
        waits.delete(active)
        if (waits.size === 0 && this.inFlight.get(sessionId) === waits) {
          this.inFlight.delete(sessionId)
        }
        if (trackActivity) {
          this.workChanged?.(sessionId)
        }
      }
    }
  }

  /** Passive cancelable wait: aborted by Stop/quit without toggling session activity or triggering child-work reads. */
  beginPassive(sessionId: string): { signal: AbortSignal; abort: () => void; end: () => void } {
    return this.begin(sessionId, false, true, undefined, false)
  }

  captureOperations(sessionId: string): (() => void)[] {
    return [...(this.inFlight.get(sessionId) ?? [])]
      .filter(({ controller, goal }) => goal && !controller.signal.aborted)
      .map(
        ({ controller }) =>
          () =>
            controller.abort(new Error('stopped during goal change'))
      )
  }

  abort(sessionId: string, reason: string | Error): { reached: boolean; handedOver: boolean } {
    let reached = false
    let handedOver = false
    for (const { controller, handover, goal } of this.inFlight.get(sessionId) ?? []) {
      reached ||= (handover || goal) && !controller.signal.aborted
      handedOver ||= handover && !controller.signal.aborted
      controller.abort(typeof reason === 'string' ? new Error(reason) : reason)
    }
    return { reached, handedOver }
  }

  /** Called synchronously while the exact ending child is still indexed. */
  abortBound(sessionId: string): void {
    for (const wait of this.inFlight.get(sessionId) ?? []) {
      if (wait.bound?.()) {
        wait.controller.abort(new Error('bound provider child exited'))
      }
    }
  }

  /** Abort all waits, including queued attach-drain work. */
  abortAll(reason: string): void {
    this.quitReason ??= new Error(reason)
    for (const waits of this.inFlight.values()) {
      for (const { controller } of waits) {
        controller.abort(this.quitReason)
      }
    }
  }
}
