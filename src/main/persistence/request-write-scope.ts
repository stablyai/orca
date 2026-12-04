// The writes one request starts, so its reply waits for exactly those: not for writes others queue after it.
import { AsyncLocalStorage } from 'node:async_hooks'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../shared/workspace-layout/layout-owner-switch'

type RequestWrites = { writes: Promise<void>[]; open: boolean; parent: RequestWrites | undefined }

let scope: AsyncLocalStorage<RequestWrites> | null = null

function requestScope(): AsyncLocalStorage<RequestWrites> {
  return (scope ??= new AsyncLocalStorage<RequestWrites>())
}

/** The innermost request still collecting; background work keeps a closed request's context. */
function openRequest(from: RequestWrites | undefined): RequestWrites | undefined {
  let request = from
  while (request && !request.open) {
    request = request.parent
  }
  return request
}

/** Called where a write is queued: a durable mutation, or a queue step that will apply one. */
export function noteRequestWrite(write: Promise<unknown>): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  let request = openRequest(requestScope().getStore())
  if (!request) {
    return
  }
  const settled = write.then(
    () => {},
    () => {}
  )
  // A nested request's writes are its enclosing requests' too.
  for (; request; request = openRequest(request.parent)) {
    request.writes.push(settled)
  }
}

/**
 * Runs `request` and settles once it and every write it queued meanwhile have (a write's failure is
 * the request's to report). A nested request waits only for its own writes: an enclosing request's
 * may include the queue step running it.
 */
export async function afterRequestWrites<T>(request: () => Promise<T>): Promise<T> {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return request()
  }
  const store = requestScope()
  const collected: RequestWrites = { writes: [], open: true, parent: openRequest(store.getStore()) }
  try {
    const result = await store.run(collected, request)
    collected.open = false
    if (collected.writes.length > 0) {
      await Promise.all(collected.writes)
    }
    return result
  } finally {
    // Async resources the request started keep this object; drop what it holds.
    collected.open = false
    collected.writes.length = 0
    collected.parent = undefined
  }
}
