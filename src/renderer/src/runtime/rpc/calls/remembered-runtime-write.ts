import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { translate } from '@/i18n/i18n'
import { CLIENT_WRITE_REFUSED } from '#shared/rpc-contract/client-writes/client-write-params'
import type { RpcMethodName } from '#shared/rpc-contract/rpc-params-catalog.generated'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { callRuntimeRpc, type RuntimeRpcCallOptions } from './runtime-rpc-call'
import { RuntimeRpcCallError } from './runtime-rpc-result'

// A dropped connection usually comes back within these; the form shows it as busy meanwhile.
const ASK_DELAYS_MS = [0, 1_000, 3_000]
// An unreadable reply to any call closes the shared connection, with this code for every call on it.
const CONNECTION_LOST_CODES = new Set<unknown>([
  'remote_runtime_unavailable',
  'invalid_runtime_response'
])

/** The host may have done it, and could not be asked. */
export class RuntimeWriteUnconfirmedError extends Error {
  constructor(cause: unknown) {
    super(
      translate(
        'runtime.writeUnconfirmed',
        'Not confirmed. Check whether it went through before trying again.'
      ),
      { cause }
    )
    this.name = 'RuntimeWriteUnconfirmedError'
  }
}

function errorCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

function errorData(error: unknown): object {
  // Orca Web's transport errors carry it themselves.
  const data =
    error instanceof RuntimeRpcCallError
      ? error.response.error.data
      : error instanceof Error && 'data' in error
        ? error.data
        : undefined
  return typeof data === 'object' && data !== null ? data : {}
}

function isReplyLost(error: unknown): boolean {
  const code = errorCode(error)
  const data = errorData(error)
  if ('requestSent' in data) {
    return data.requestSent === true
  }
  return CONNECTION_LOST_CODES.has(code) || code === 'runtime_timeout'
}

/**
 * Sends a write to a paired host once. After a lost reply it asks the host for that write's answer,
 * which never writes again. The host's method must keep it with `rememberClientWrite`.
 */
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
    for (const delay of ASK_DELAYS_MS) {
      await new Promise((resolve) => setTimeout(resolve, delay))
      try {
        return await callRuntimeRpc<TResult>(
          target,
          'clientWrite.answer',
          { method, clientWriteId },
          options
        )
      } catch (error) {
        if (CLIENT_WRITE_REFUSED in errorData(error)) {
          throw error
        }
        // A timeout means the write still runs; any other answer means this host can't say.
        if (!CONNECTION_LOST_CODES.has(errorCode(error))) {
          break
        }
      }
    }
    throw new RuntimeWriteUnconfirmedError(lost)
  }
}
