import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { RuntimeRpcCallQueuePool } from '#shared/remote-runtime/rpc/runtime-rpc-call-queue'

export const runtimeCallQueuePool = new RuntimeRpcCallQueuePool()

export function enqueueRuntimeCallOnPool<T>(
  pool: RuntimeRpcCallQueuePool,
  selector: string,
  method: string,
  run: () => Promise<T>,
  signal?: AbortSignal,
  params?: unknown,
  chatImage?: boolean
): Promise<T> {
  const queued = pool.enqueue(selector, method, run, 0, signal, params, chatImage)
  if (!signal) {
    return queued
  }
  // When run() holds its slot until an older host settles after abort, reject the caller at once.
  queued.catch(() => {})
  return waitForPromiseWithSignal(queued, signal)
}

export function enqueueRuntimeCall<T>(
  selector: string,
  method: string,
  run: () => Promise<T>,
  signal?: AbortSignal,
  params?: unknown,
  chatImage?: boolean
): Promise<T> {
  return enqueueRuntimeCallOnPool(
    runtimeCallQueuePool,
    selector,
    method,
    run,
    signal,
    params,
    chatImage
  )
}
