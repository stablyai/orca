/** Collects the chats an account hold freed and starts one scoped continue pass for them, coalescing
 *  the wakes of one microtask into a single pass so a batch of freed chats runs together. */
export function createUsageLimitHoldWake(input: {
  isDisposed: () => boolean
  isRunning: () => boolean
  runPass: (scopedIds: ReadonlySet<string>) => Promise<void>
}): {
  wake: (sessionId: string) => void
  clear: () => void
  /** The ids still waiting for a pass, draining the set; null when there is none. */
  drainPending: () => ReadonlySet<string> | null
} {
  const pending = new Set<string>()
  let scheduled = false
  return {
    wake(sessionId: string): void {
      if (input.isDisposed()) {
        return
      }
      pending.add(sessionId)
      if (scheduled) {
        return
      }
      scheduled = true
      queueMicrotask(() => {
        scheduled = false
        if (!input.isDisposed() && !input.isRunning() && pending.size > 0) {
          const next = new Set(pending)
          pending.clear()
          void input.runPass(next)
        }
      })
    },
    clear: () => pending.clear(),
    drainPending: () => {
      if (pending.size === 0) {
        return null
      }
      const next = new Set(pending)
      pending.clear()
      return next
    }
  }
}
