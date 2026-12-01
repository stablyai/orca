import { CodexAppServerTimeoutError } from '../codex-app-server-request-error'
import { codexFrameThreadId, codexTurnId } from './codex-shared-server-frames'

const MAX_RECENT_COMPLETED_TURNS = 1_024

/** Every turn running on one server, seen before any chat's queue so backpressure can't hide it,
 *  plus turn/starts still in flight, so Stop can prove each of a chat's turns ended. */
export class CodexSharedServerTurns {
  private readonly running = new Map<string, string>()
  private readonly recentlyCompleted = new Set<string>()
  /** Re-checked on every change; each leaves at its deadline, so retries on a turn that never
   *  ends hold nothing. */
  private readonly waiters = new Set<() => void>()
  private readonly listeners = new Set<() => void>()
  private readonly pendingStarts = new Map<string, Set<Promise<unknown>>>()
  /** Threads whose turn/start timed out unanswered: Codex may still run it, so a Stop stays
   *  unproven until that turn is seen starting or the server exits. */
  private readonly unansweredStarts = new Map<string, Set<Promise<unknown>>>()

  trackStart(threadId: string, request: Promise<unknown>): void {
    const pending = this.pendingStarts.get(threadId) ?? new Set()
    pending.add(request)
    this.pendingStarts.set(threadId, pending)
    const settle = (): void => {
      pending.delete(request)
      if (pending.size === 0 && this.pendingStarts.get(threadId) === pending) {
        this.pendingStarts.delete(threadId)
      }
      this.changed()
    }
    request.then(settle, (error: unknown) => {
      if (error instanceof CodexAppServerTimeoutError) {
        const unanswered = this.unansweredStarts.get(threadId) ?? new Set()
        unanswered.add(request)
        this.unansweredStarts.set(threadId, unanswered)
      }
      settle()
    })
  }

  noteStarted(threadId: string, turnId: string): void {
    this.unansweredStarts.delete(threadId)
    if (!this.recentlyCompleted.has(turnId)) {
      this.running.set(threadId, turnId)
      this.changed()
    }
  }

  observe(method: string, params: unknown): void {
    const threadId = codexFrameThreadId(params)
    const turnId = codexTurnId(params)
    if (!threadId || !turnId) {
      return
    }
    if (method === 'turn/started') {
      this.noteStarted(threadId, turnId)
    } else if (method === 'turn/completed') {
      this.complete(threadId, turnId)
    }
  }

  runningOn(threadId: string): string | undefined {
    return this.running.get(threadId)
  }

  anyStartPending(threads: readonly string[], exclude?: ReadonlySet<Promise<unknown>>): boolean {
    for (const threadId of threads) {
      const pending = this.pendingStarts.get(threadId)
      if (pending) {
        if (!exclude) {
          return true
        }
        for (const req of pending) {
          if (!exclude.has(req)) {
            return true
          }
        }
      }
      const unanswered = this.unansweredStarts.get(threadId)
      if (unanswered) {
        if (!exclude) {
          return true
        }
        for (const req of unanswered) {
          if (!exclude.has(req)) {
            return true
          }
        }
      }
    }
    return false
  }

  /** true once `done()` holds, false at the deadline (none when null); re-checked whenever a turn,
   *  start or open ends, or a chat leaves. */
  waitUntil(done: () => boolean, ms: number | null): Promise<boolean> {
    if (done()) {
      return Promise.resolve(true)
    }
    return new Promise((resolve) => {
      const finish = (value: boolean): void => {
        clearTimeout(timer)
        this.waiters.delete(check)
        resolve(value)
      }
      const check = (): void => {
        if (done()) {
          finish(true)
        }
      }
      const timer = ms === null ? undefined : setTimeout(() => finish(done()), ms)
      this.waiters.add(check)
    })
  }

  onChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  changed(): void {
    for (const check of this.waiters) {
      check()
    }
    for (const listener of this.listeners) {
      listener()
    }
  }

  /** The process is gone, so every turn it ran is over. */
  endAll(): void {
    this.running.clear()
    this.pendingStarts.clear()
    this.unansweredStarts.clear()
    this.changed()
  }

  private complete(threadId: string, turnId: string): void {
    if (this.running.get(threadId) === turnId) {
      this.running.delete(threadId)
    }
    this.recentlyCompleted.add(turnId)
    if (this.recentlyCompleted.size > MAX_RECENT_COMPLETED_TURNS) {
      const oldest = this.recentlyCompleted.values().next()
      if (!oldest.done) {
        this.recentlyCompleted.delete(oldest.value)
      }
    }
    this.changed()
  }
}
