import { codexFrameThreadId, codexTurnId } from './codex-shared-server-frames'

const MAX_RECENT_COMPLETED_TURNS = 1_024

/** Every turn running on one server, seen before any chat's queue so backpressure can't hide it,
 *  plus turn/starts still in flight, so Stop can prove each of a chat's turns ended. */
export class CodexSharedServerTurns {
  private readonly running = new Map<string, { turnId: string; started: boolean }>()
  private readonly recentlyCompleted = new Set<string>()
  /** Re-checked on every change; each leaves at its deadline, so retries on a turn that never
   *  ends hold nothing. */
  private readonly waiters = new Set<() => void>()
  /** Per-thread waiters woken only when that thread changes (or the server exits). */
  private readonly waitersByThread = new Map<string, Set<() => void>>()
  private readonly pendingStarts = new Map<string, Set<Promise<unknown>>>()

  trackStart(threadId: string, request: Promise<unknown>): void {
    const pending = this.pendingStarts.get(threadId) ?? new Set()
    pending.add(request)
    this.pendingStarts.set(threadId, pending)
    const settle = (): void => {
      pending.delete(request)
      if (pending.size === 0 && this.pendingStarts.get(threadId) === pending) {
        this.pendingStarts.delete(threadId)
      }
      this.changed(threadId)
    }
    request.then(settle, settle)
  }

  noteStarted(threadId: string, turnId: string, fromNotification = false): void {
    if (this.recentlyCompleted.has(turnId)) {
      return
    }
    const existing = this.running.get(threadId)
    if (existing?.turnId === turnId && (!fromNotification || existing.started)) {
      return
    }
    if (fromNotification && existing?.turnId !== turnId) {
      // One turn/started proves at most the oldest in-flight start; newer retries stay pending.
      const pending = this.pendingStarts.get(threadId)
      const oldest = pending?.values().next()
      if (pending && oldest && !oldest.done) {
        pending.delete(oldest.value)
        if (pending.size === 0) {
          this.pendingStarts.delete(threadId)
        }
      }
    }
    this.running.set(threadId, { turnId, started: fromNotification })
    this.changed(threadId)
  }

  observe(method: string, params: unknown): void {
    const threadId = codexFrameThreadId(params)
    const turnId = codexTurnId(params)
    if (!threadId || !turnId) {
      return
    }
    if (method === 'turn/started') {
      this.noteStarted(threadId, turnId, true)
    } else if (method === 'turn/completed') {
      this.complete(threadId, turnId)
    }
  }

  runningOn(threadId: string): string | undefined {
    return this.running.get(threadId)?.turnId
  }

  hasObservedStart(threadId: string, turnId: string): boolean {
    const current = this.running.get(threadId)
    return current?.turnId === turnId && current.started
  }

  anyStartPending(threads: readonly string[]): boolean {
    return threads.some((threadId) => this.pendingStarts.has(threadId))
  }

  /** true once `done()` holds, false at the deadline (none when null); when `threadId` is given,
   *  only changes on that thread (or server exit) re-check this waiter. */
  waitUntil(done: () => boolean, ms: number | null, threadId?: string): Promise<boolean> {
    if (done()) {
      return Promise.resolve(true)
    }
    return new Promise((resolve) => {
      const finish = (value: boolean): void => {
        clearTimeout(timer)
        if (threadId === undefined) {
          this.waiters.delete(check)
        } else {
          const bucket = this.waitersByThread.get(threadId)
          if (bucket) {
            bucket.delete(check)
            if (bucket.size === 0) {
              this.waitersByThread.delete(threadId)
            }
          }
        }
        resolve(value)
      }
      const check = (): void => {
        if (done()) {
          finish(true)
        }
      }
      const timer = ms === null ? undefined : setTimeout(() => finish(done()), ms)
      if (threadId === undefined) {
        this.waiters.add(check)
      } else {
        let bucket = this.waitersByThread.get(threadId)
        if (!bucket) {
          bucket = new Set()
          this.waitersByThread.set(threadId, bucket)
        }
        bucket.add(check)
      }
    })
  }

  changed(threadId?: string): void {
    for (const check of this.waiters) {
      check()
    }
    if (threadId !== undefined) {
      const bucket = this.waitersByThread.get(threadId)
      if (bucket) {
        for (const check of bucket) {
          check()
        }
      }
      return
    }
    for (const bucket of this.waitersByThread.values()) {
      for (const check of bucket) {
        check()
      }
    }
  }

  /** The process is gone, so every turn it ran is over. */
  endAll(): void {
    this.running.clear()
    this.pendingStarts.clear()
    this.changed()
  }

  complete(threadId: string, turnId: string): void {
    if (this.running.get(threadId)?.turnId === turnId) {
      this.running.delete(threadId)
    }
    this.recentlyCompleted.add(turnId)
    if (this.recentlyCompleted.size > MAX_RECENT_COMPLETED_TURNS) {
      const oldest = this.recentlyCompleted.values().next()
      if (!oldest.done) {
        this.recentlyCompleted.delete(oldest.value)
      }
    }
    this.changed(threadId)
  }
}
