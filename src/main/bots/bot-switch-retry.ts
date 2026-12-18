export type Pending = {
  id: string
  sessions: Set<string>
  released: Promise<void>
  release: () => void
  waiting?: boolean
  timer?: NodeJS.Timeout
  writing?: Promise<void>
  saving?: Promise<unknown>
  running?: Promise<void>
  stopped?: boolean
  recover?: () => Promise<void>
}

// One timer per transaction, even if multiple seats or resumed queues are waiting.
export function retryWhileWaiting(pending: Pending, delay = 250) {
  if (!pending.waiting || !pending.recover || pending.timer || pending.stopped) {
    return
  }
  pending.timer = setTimeout(() => {
    void pending.recover?.().catch(() => {
      pending.timer = undefined
      retryWhileWaiting(pending, Math.min(delay * 2, 10_000))
    })
  }, delay)
  pending.timer.unref()
}
