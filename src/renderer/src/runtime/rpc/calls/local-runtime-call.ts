import { waitForPromiseWithSignal } from '../../../../../shared/concurrency/abort-signal-reason'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RpcMethodName } from '../../../../../shared/rpc-contract/rpc-params-catalog.generated'
import {
  createRuntimeRpcAbortError,
  RuntimeRpcDeadlineError
} from './abortable-runtime-environment-call'

type LocalRuntimeCallOptions = {
  timeoutMs?: number
  signal?: AbortSignal
  abortableLocal?: boolean
}

// Reads only: a write reported failed at its deadline may still complete and be sent twice.
const LOCAL_DEADLINE_READS: ReadonlySet<string> = new Set<RpcMethodName>([
  'automation.list',
  'automation.runs',
  'automation.show'
])

export async function callLocalRuntime(
  method: string,
  params: unknown,
  options: LocalRuntimeCallOptions
): Promise<RuntimeRpcResponse<unknown>> {
  if (
    options.abortableLocal &&
    options.signal &&
    typeof window.api.runtime.subscribe === 'function'
  ) {
    return await callLocalRuntimeRpcAbortable(method, params, options.signal)
  }
  const call = window.api.runtime.call({ method, params })
  return await (LOCAL_DEADLINE_READS.has(method) ? waitWithinDeadline(method, call, options) : call)
}

/** Ends only the caller's wait: a one-shot call keeps main's slow-RPC trace and needs no web socket of its own. */
async function waitWithinDeadline<T>(
  method: string,
  call: Promise<T>,
  { timeoutMs, signal }: LocalRuntimeCallOptions
): Promise<T> {
  const deadline = new AbortController()
  const timer =
    timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          console.warn(`[runtime-rpc] local ${method} did not answer within ${timeoutMs}ms`)
          deadline.abort(new RuntimeRpcDeadlineError(method))
        }, timeoutMs)
  try {
    return await waitForPromiseWithSignal(
      call,
      signal ? AbortSignal.any([deadline.signal, signal]) : deadline.signal
    )
  } finally {
    clearTimeout(timer)
  }
}

async function callLocalRuntimeRpcAbortable(
  method: string,
  params: unknown,
  signal: AbortSignal
): Promise<RuntimeRpcResponse<unknown>> {
  if (signal.aborted) {
    throw createRuntimeRpcAbortError()
  }
  return new Promise<RuntimeRpcResponse<unknown>>((resolve, reject) => {
    let settled = false
    let handle: { unsubscribe: () => void } | null = null
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort)
      handle?.unsubscribe()
      handle = null
    }
    const onAbort = () => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      reject(createRuntimeRpcAbortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    void window.api.runtime
      .subscribe({ method, params }, (response) => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        resolve(response)
      })
      .then(
        (opened) => {
          if (settled) {
            opened.unsubscribe()
            return
          }
          handle = opened
        },
        (error) => {
          if (settled) {
            return
          }
          settled = true
          cleanup()
          reject(error)
        }
      )
  })
}
