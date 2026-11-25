import { RuntimeRpcCallQueuePool } from '../../../../shared/remote-runtime/rpc/runtime-rpc-call-queue'
import type { RuntimeRpcCallLane } from '../../../../shared/remote-runtime/rpc/runtime-rpc-call-lane'

export const runtimeCallQueuePool = new RuntimeRpcCallQueuePool()

export function enqueueRuntimeCall<T>(
  selector: string,
  method: string,
  run: () => Promise<T>,
  signal?: AbortSignal,
  params?: unknown,
  lane?: RuntimeRpcCallLane
): Promise<T> {
  return runtimeCallQueuePool.enqueue(selector, method, run, 0, signal, params, lane)
}
