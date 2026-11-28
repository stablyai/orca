// The writes one request starts, so its reply waits for exactly those: not for writes others queue after it.
import { AsyncLocalStorage } from 'node:async_hooks'

type RequestWrites = { writes: Promise<void>[]; open: boolean }

const scope = new AsyncLocalStorage<RequestWrites>()

/** Called where a write is queued: a durable mutation, or a queue step that will apply one. */
export function noteRequestWrite(write: Promise<unknown>): void {
  const request = scope.getStore()
  // Background work a request started keeps its context; once it answered, nothing waits for these.
  if (request?.open) {
    request.writes.push(
      write.then(
        () => {},
        () => {}
      )
    )
  }
}

/**
 * Runs `request` and settles once it and every write it queued meanwhile have (a write's failure is
 * the request's to report). Inside an enclosing request, waits for that request's writes so far.
 */
export async function afterRequestWrites<T>(request: () => Promise<T>): Promise<T> {
  const enclosing = scope.getStore()
  if (enclosing?.open) {
    const result = await request()
    await Promise.all(enclosing.writes)
    return result
  }
  const collected: RequestWrites = { writes: [], open: true }
  try {
    const result = await scope.run(collected, request)
    collected.open = false
    await Promise.all(collected.writes)
    return result
  } finally {
    collected.open = false
  }
}
