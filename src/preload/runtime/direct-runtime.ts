import { isRenewableDocumentStream } from '#shared/rpc-contract/document-runtime-methods'
import {
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_SUBSCRIBE_METHOD,
  backendRuntimeUnavailableResponse
} from '#shared/backend/backend-document-ipc'
import { backendRoleMessages } from '#shared/backend/backend-service-constants'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  backendUsageTransport,
  callDocument,
  onPortOpen,
  onStream
} from '../usage/backend-port-client'
import type { RuntimeEnvironmentSubscriptionHandle } from './runtime-environment-subscriptions'

let portOpen = false
const waiting = new Set<() => void>()

backendUsageTransport.onConnectionChanged((connected) => {
  portOpen &&= connected
})

onPortOpen(() => {
  portOpen = true
  const starts = Array.from(waiting)
  waiting.clear()
  starts.forEach((start) => start())
})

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
  callback: (response: RuntimeRpcResponse<unknown>) => void,
  onLost?: () => void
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
    waiting.delete(start)
    remove()
    controller.abort()
  }
  function ended(): void {
    if (!controller.signal.aborted) {
      unsubscribe()
      callback(unavailable(subscriptionId))
    }
  }
  function start(): void {
    if (controller.signal.aborted) {
      return
    }
    void callDocument(
      BACKEND_RUNTIME_SUBSCRIBE_METHOD,
      { ...args, subscriptionId },
      controller.signal
    ).then(ended, () => {
      if (controller.signal.aborted || portOpen || !isRenewableDocumentStream(args.method)) {
        ended()
        return
      }
      waiting.add(start)
      onLost?.()
    })
  }
  start()
  return {
    unsubscribe,
    sendBinary() {
      throw new Error('Local runtime subscriptions do not accept binary input')
    }
  }
}
