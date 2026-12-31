import { sharedPromiseSettlementWaiters } from '#shared/concurrency/promise-settlement-waiters'

export function createRouteRetirement(): {
  promise: Promise<void>
  resolve: () => void
  reject: (error: unknown) => void
} {
  let resolve = (): void => {}
  let reject = (_error: unknown): void => {}
  const promise = new Promise<void>((innerResolve, innerReject) => {
    resolve = innerResolve
    reject = innerReject
  })
  void promise.catch(() => undefined)
  return { promise, resolve, reject }
}

/** Abort the wait without cancelling the underlying route work. */
export function waitForRoute<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return sharedPromiseSettlementWaiters(work).wait({
    signal,
    deferSettled: true,
    createAbortError: () => new Error('browser_client_network_route_aborted')
  })
}
