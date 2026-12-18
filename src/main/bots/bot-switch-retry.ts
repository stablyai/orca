export type Pending = {
  id: string
  sessions: Map<string, PromiseWithResolvers<void>>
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

// A committed seat with a fresh projection can resume independently. Rollback must
// retain every fence until its journal is durably retired.
export async function publishSwitchSeats(
  pending: Pending,
  committed: boolean,
  publish: (id: string) => void | Promise<void>
) {
  const failures: unknown[] = []
  for (const [id, seat] of pending.sessions) {
    try {
      await publish(id)
      if (committed) {
        pending.sessions.delete(id)
        seat.resolve()
      }
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length) {
    throw new AggregateError(failures, 'Bot chat status refresh pending')
  }
}
