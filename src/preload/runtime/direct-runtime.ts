import {
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_SUBSCRIBE_METHOD,
  backendRuntimeUnavailableResponse
} from '#shared/backend/backend-document-ipc'
import { backendRoleMessages } from '#shared/backend/backend-service-constants'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { callDocument, onStream } from '../usage/backend-port-client'
import type { RuntimeEnvironmentSubscriptionHandle } from './runtime-environment-subscriptions'

function unavailable(id: string) {
  return backendRuntimeUnavailableResponse(id, backendRoleMessages('runtime').disconnected)
}

export async function callRuntime(args: unknown): Promise<RuntimeRpcResponse<unknown>> {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The document peer returns the dispatcher response unchanged.
    return (await callDocument(BACKEND_RUNTIME_CALL_METHOD, args)) as RuntimeRpcResponse<unknown>
  } catch {
    return unavailable('desktop-ipc')
  }
}

export function subscribeRuntime(
  subscriptionId: string,
  args: { method: string; params?: unknown },
  callback: (response: RuntimeRpcResponse<unknown>) => void
): RuntimeEnvironmentSubscriptionHandle {
  const controller = new AbortController()
  const remove = onStream(subscriptionId, (payload) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the backend stream dispatcher emits this subscription's frames.
    const response = payload as RuntimeRpcResponse<unknown>
    if (!response.ok) {
      unsubscribe()
    }
    callback(response)
  })
  function unsubscribe(): void {
    remove()
    controller.abort()
  }
  function ended(): void {
    if (!controller.signal.aborted) {
      unsubscribe()
      callback(unavailable(subscriptionId))
    }
  }
  void callDocument(
    BACKEND_RUNTIME_SUBSCRIBE_METHOD,
    { ...args, subscriptionId },
    controller.signal
  ).then(ended, ended)
  return {
    unsubscribe,
    sendBinary() {
      throw new Error('Local runtime subscriptions do not accept binary input')
    }
  }
}
