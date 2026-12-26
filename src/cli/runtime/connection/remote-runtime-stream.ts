import type { PairedRuntimeConnection } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { subscribeRemoteRuntimeTransport } from '../../../shared/remote-runtime/requests/remote-runtime-subscription-transport'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import { errorMessage } from '../../../shared/errors/error-message'
import { clientCapabilitiesFor } from './websocket-transport'
import { RuntimeClientError, RuntimeRpcFailureError } from './types'
import {
  RUNTIME_STREAM_REQUEST_TIMEOUT_MS,
  type RuntimeStream,
  type RuntimeStreamCallbacks,
  type RuntimeStreamEnd
} from './runtime-stream-types'

const SUBSCRIBE_TIMEOUT_MS = 30_000

type UnaryCall = (method: string, params: unknown, timeoutMs?: number) => Promise<unknown>

/** Opens `method` as a stream on a paired host; `fallbackCall` serves hosts whose link has no request lane. */
export async function openRemoteRuntimeStream(
  connection: PairedRuntimeConnection,
  method: string,
  params: unknown,
  callbacks: RuntimeStreamCallbacks,
  signal: AbortSignal | undefined,
  fallbackCall: UnaryCall
): Promise<RuntimeStream> {
  let settle: (end: RuntimeStreamEnd) => void = () => {}
  let done = false
  const ended = new Promise<RuntimeStreamEnd>((resolve) => {
    settle = resolve
  })
  let closeSubscription = (): void => {}
  const finish = (end: RuntimeStreamEnd): void => {
    if (done) {
      return
    }
    done = true
    closeSubscription()
    settle(end)
  }
  let subscription
  try {
    subscription = await subscribeRemoteRuntimeTransport<unknown>(
      connection,
      method,
      params,
      SUBSCRIBE_TIMEOUT_MS,
      {
        onResponse: (response) => {
          if (response.ok) {
            callbacks.onFrame(response.result)
          } else {
            finish({ kind: 'error', error: new RuntimeRpcFailureError(response) })
          }
        },
        onError: (error) => finish({ kind: 'error', error: toClientError(error) }),
        onClose: () => finish({ kind: 'disconnected' })
      },
      { clientCapabilities: clientCapabilitiesFor(method), ...(signal ? { signal } : {}) }
    )
  } catch (error) {
    throw toClientError(error)
  }
  closeSubscription = subscription.close
  if (done) {
    subscription.close()
  }
  const sendRequest = subscription.sendRequest
  return {
    ended,
    close: () => finish({ kind: 'closed' }),
    request: async (requestMethod: string, requestParams: unknown, timeoutMs?: number) => {
      if (done) {
        throw new RuntimeClientError('runtime_unavailable', 'The Orca connection closed.')
      }
      if (!sendRequest) {
        return await fallbackCall(requestMethod, requestParams, timeoutMs)
      }
      let response
      try {
        response = await sendRequest(
          requestMethod,
          requestParams,
          timeoutMs ?? RUNTIME_STREAM_REQUEST_TIMEOUT_MS
        )
      } catch (error) {
        throw toClientError(error)
      }
      if (!response.ok) {
        throw new RuntimeRpcFailureError(response)
      }
      return response.result
    }
  }
}

function toClientError(error: unknown): RuntimeClientError {
  if (error instanceof RuntimeClientError) {
    return error
  }
  if (error instanceof RemoteRuntimeClientError) {
    return new RuntimeClientError(error.code, error.message, error.data)
  }
  return new RuntimeClientError('runtime_unavailable', errorMessage(error))
}
