// The writes one request starts, so its reply waits for exactly those: not for writes others queue after it.
import { AsyncLocalStorage } from 'node:async_hooks'

type RequestWrites = { writes: Promise<void>[]; open: boolean; parent: RequestWrites | undefined }

const scope = new AsyncLocalStorage<RequestWrites>()

/** Called where a write is queued: a durable mutation, or a queue step that will apply one. */
export function noteRequestWrite(write: Promise<unknown>): void {
  const settled = write.then(
    () => {},
    () => {}
  )
  // A nested request's writes are its enclosing requests' too. Background work a request started
  // keeps its context; once it answered, nothing waits for these.
  for (let request = scope.getStore(); request; request = request.parent) {
    if (request.open) {
      request.writes.push(settled)
    }
  }
}

/**
 * Runs `request` and settles once it and every write it queued meanwhile have (a write's failure is
 * the request's to report). A nested request waits only for its own writes: an enclosing request's
 * may include the queue step running it.
 */
export async function afterRequestWrites<T>(request: () => Promise<T>): Promise<T> {
  const collected: RequestWrites = { writes: [], open: true, parent: scope.getStore() }
  try {
    const result = await scope.run(collected, request)
    collected.open = false
    await Promise.all(collected.writes)
    return result
  } finally {
    collected.open = false
  }
}
