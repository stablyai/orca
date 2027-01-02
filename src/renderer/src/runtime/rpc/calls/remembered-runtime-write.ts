import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { CLIENT_WRITE_REFUSED } from '#shared/rpc-contract/client-writes/client-write-params'
import type { RpcMethodName } from '#shared/rpc-contract/rpc-params-catalog.generated'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { TypedReplyMethod, UntypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { callRuntimeRpc, type RuntimeRpcCallOptions } from './runtime-rpc-call'
import {
  isRuntimeRequestUnsent,
  RuntimeConnectionChangedBeforeSendError,
  RuntimeRpcCallError,
  runtimeRpcErrorData
} from './runtime-rpc-result'

// A dropped connection usually comes back within these; the form shows it as busy meanwhile.
const ASK_DELAYS_MS = [0, 1_000, 3_000]
// Covers every ask together, however long the write's own timeout is.
const ASK_BUDGET_MS = 10_000
// An unreadable reply to any call closes the shared connection, with this code for every call on it.
const CONNECTION_LOST_CODES = new Set<unknown>([
  'remote_runtime_unavailable',
  'invalid_runtime_response'
])

function errorCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

export function isReplyLost(error: unknown): boolean {
  const code = errorCode(error)
  return (
    !isRuntimeRequestUnsent(error) &&
    (CONNECTION_LOST_CODES.has(code) ||
      code === 'runtime_timeout' ||
      // Disconnected by hand while the request was out.
      code === 'runtime_manually_disconnected')
  )
}

/** The write certainly changed nothing: it never left, or the host answered no. */
export function isWriteKnownFailed(error: unknown): boolean {
  return (
    isRuntimeRequestUnsent(error) ||
    error instanceof RuntimeConnectionChangedBeforeSendError ||
    (error instanceof RuntimeRpcCallError && !isReplyLost(error))
  )
}

/**
 * Sends a write to a paired host once. After a lost reply it asks the host for that write's answer,
 * which never writes again. It rejects with the lost reply when the host cannot say, as an older or
 * restarted one can't. The host's method must keep the answer with `rememberClientWrite`.
 */
export async function callRememberedRuntimeWrite<Method extends TypedReplyMethod>(
  target: RuntimeClientTarget,
  method: Method,
  params: RpcSendParams<Method> & object,
  options?: RuntimeRpcCallOptions
): Promise<RpcResultByMethod[Method]>
export async function callRememberedRuntimeWrite<
  TResult,
  Method extends RpcMethodName = RpcMethodName
>(
  target: RuntimeClientTarget,
  method: UntypedReplyMethod<Method, RpcMethodName>,
  params: object,
  options?: RuntimeRpcCallOptions
): Promise<NoInfer<TResult>>
export async function callRememberedRuntimeWrite<TResult>(
  target: RuntimeClientTarget,
  method: RpcMethodName,
  params: object,
  options: RuntimeRpcCallOptions = {}
): Promise<TResult> {
  // In Orca Web, `local` is its paired server.
  if (target.kind === 'local' && !isPairedWebClientWindow()) {
    return callRuntimeRpc<TResult>(target, method, params, options)
  }
  const clientWriteId = createNonSecureContextUuid()
  let sent = false
  try {
    return await callRuntimeRpc<TResult>(
      target,
      method,
      { ...params, clientWriteId },
      {
        ...options,
        beforeSend: () => {
          options.beforeSend?.()
          sent = true
        }
      }
    )
  } catch (lost) {
    if (!sent || !isReplyLost(lost)) {
      throw lost
    }
    const budget = AbortSignal.timeout(ASK_BUDGET_MS)
    for (const delay of ASK_DELAYS_MS) {
      try {
        await waitForPromiseWithSignal(new Promise((resolve) => setTimeout(resolve, delay)), budget)
        return await waitForPromiseWithSignal(
          callRuntimeRpc<TResult>(
            target,
            'clientWrite.answer',
            { method, clientWriteId },
            { ...options, timeoutMs: ASK_BUDGET_MS }
          ),
          budget
        )
      } catch (error) {
        if (CLIENT_WRITE_REFUSED in runtimeRpcErrorData(error)) {
          throw error
        }
        // A timeout means the write still runs or the budget is spent; any other answer means this host can't say.
        if (!CONNECTION_LOST_CODES.has(errorCode(error))) {
          break
        }
      }
    }
    throw lost
  }
}
