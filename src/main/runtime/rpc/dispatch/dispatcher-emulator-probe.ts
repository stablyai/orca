import { emulatorProbe, emulatorProbeError } from '../../../emulator/emulator-probe'
import type { RpcDispatchStreamingOptions } from './dispatcher-stream-options'
import type { RpcRequest } from '../core'

/**
 * Only emulator calls are probed, on both the unary and streaming-unary paths, so socket
 * traffic keeps the same diagnostics as in-process dispatch. Handler errors run the
 * caller's hook wherever the dispatch fails, probed or not.
 */
export function createDispatchEmulatorProbe(
  request: RpcRequest,
  options?: Pick<RpcDispatchStreamingOptions, 'onHandlerError'>
): {
  start(): void
  fail(error: unknown): void
} {
  const probe = request.method.startsWith('emulator.')
  return {
    start(): void {
      if (probe) {
        emulatorProbe(`rpc ${request.method}`, request.params)
      }
    },
    fail(error: unknown): void {
      options?.onHandlerError?.(error)
      if (probe) {
        emulatorProbeError(`rpc ${request.method}`, error, {
          params: request.params
        })
      }
    }
  }
}
