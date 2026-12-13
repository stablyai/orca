/** Coalesce each key until quiet, with a maximum delay under sustained churn.
 * emit reads current state; callers choose windows appropriate to their stream. */

export type KeyedTrailingEdgeCoalescer = {
  schedule: (key: string) => void
  cancel: (key: string) => void
  flush: (key: string) => void
  flushAll: () => void
  dispose: () => void
}

export type KeyedTrailingEdgeCoalescerOptions = {
  flushMs: number
  maxWaitMs: number
  /** When set, drain due keys in bounded slices per turn so bulk bursts yield to interactive IPC. */
  maxSliceMs?: number
}

type PendingEntry = {
  firstScheduledAt: number
  dueAt: number
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): ReturnType<typeof setTimeout> {
  if (typeof timer.unref === 'function') {
    timer.unref()
  }
  return timer
}

export function createKeyedTrailingEdgeCoalescer(
  emit: (key: string) => void,
  options: KeyedTrailingEdgeCoalescerOptions
): KeyedTrailingEdgeCoalescer {
  const pending = new Map<string, PendingEntry>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let timerDueAt = Number.POSITIVE_INFINITY

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
      timerDueAt = Number.POSITIVE_INFINITY
    }
  }

  const armFor = (dueAt: number, now: number): void => {
    if (timer !== null && timerDueAt <= dueAt) {
      return
    }
    clearTimer()
    timerDueAt = dueAt
    timer = unrefTimer(setTimeout(drainDue, Math.max(0, dueAt - now)))
  }

  const scheduleNextTimer = (now: number): void => {
    if (pending.size === 0) {
      clearTimer()
      return
    }
    let earliest = Number.POSITIVE_INFINITY
    for (const entry of pending.values()) {
      if (entry.dueAt < earliest) {
        earliest = entry.dueAt
      }
    }
    clearTimer()
    timerDueAt = earliest
    timer = unrefTimer(setTimeout(drainDue, Math.max(0, earliest - now)))
  }

  const fire = (key: string): void => {
    if (!pending.delete(key)) {
      return
    }
    emit(key)
  }

  const drainDue = (): void => {
    timer = null
    timerDueAt = Number.POSITIVE_INFINITY
    const sliceStart = performance.now()
    const maxSliceMs = options.maxSliceMs
    let emitted = 0
    for (const [key, entry] of Array.from(pending.entries())) {
      if (entry.dueAt > sliceStart) {
        continue
      }
      if (maxSliceMs !== undefined && emitted > 0 && performance.now() - sliceStart >= maxSliceMs) {
        timerDueAt = 0
        timer = unrefTimer(setTimeout(drainDue, 0))
        return
      }
      if (pending.get(key) === entry) {
        pending.delete(key)
        emitted += 1
        emit(key)
      }
    }
    scheduleNextTimer(performance.now())
  }

  return {
    schedule(key: string): void {
      // Monotonic so a wall-clock change cannot move the maxWaitMs deadline.
      const now = performance.now()
      const existing = pending.get(key)
      if (existing) {
        const remainingMs = options.maxWaitMs - (now - existing.firstScheduledAt)
        if (remainingMs <= 0) {
          fire(key)
          if (pending.size === 0) {
            clearTimer()
          }
          return
        }
        const dueAt = now + Math.min(options.flushMs, remainingMs)
        existing.dueAt = dueAt
        armFor(dueAt, now)
        return
      }
      const dueAt = now + Math.min(options.flushMs, options.maxWaitMs)
      pending.set(key, { firstScheduledAt: now, dueAt })
      armFor(dueAt, now)
    },
    cancel(key: string): void {
      if (pending.delete(key) && pending.size === 0) {
        clearTimer()
      }
    },
    flush(key: string): void {
      fire(key)
      if (pending.size === 0) {
        clearTimer()
      }
    },
    flushAll(): void {
      clearTimer()
      // Snapshot keys: emit can schedule new work while fire deletes pending entries.
      for (const key of Array.from(pending.keys())) {
        fire(key)
      }
    },
    dispose(): void {
      clearTimer()
      pending.clear()
    }
  }
}
