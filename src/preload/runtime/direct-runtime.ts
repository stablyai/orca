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

type ActiveRenewal = {
  onPortOpen(generation: number): void
  onDisconnect(): void
}

let portOpen = false
let portGeneration = 0
const activeRenewals = new Set<ActiveRenewal>()

onPortOpen(() => {
  portOpen = true
  const generation = ++portGeneration
  for (const entry of Array.from(activeRenewals)) {
    entry.onPortOpen(generation)
  }
})

backendUsageTransport.onConnectionChanged((connected, meta) => {
  if (!connected) {
    portOpen = false
    for (const entry of Array.from(activeRenewals)) {
      entry.onDisconnect()
    }
  } else if (meta?.initial) {
    portOpen = true
    portGeneration += 1
  }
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
  const renewable = isRenewableDocumentStream(args.method)
  let disposed = false
  let controller = new AbortController()
  let waitingForPort = false
  let notifiedLost = false
  let attemptPort = 0
  let attemptDisconnected = false

  const remove = onStream(subscriptionId, (payload) => {
    if (disposed) {
      return
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the backend stream dispatcher emits this subscription's frames.
    const response = payload as RuntimeRpcResponse<unknown>
    if (!response.ok) {
      unsubscribe()
    }
    callback(response)
  })

  function unsubscribe(): void {
    if (disposed) {
      return
    }
    disposed = true
    waitingForPort = false
    activeRenewals.delete(renewal)
    remove()
    controller.abort()
  }

  function ended(attempt: AbortController): void {
    if (disposed || attempt !== controller) {
      return
    }
    unsubscribe()
    callback(unavailable(subscriptionId))
  }

  function rejected(attempt: AbortController): void {
    if (disposed || attempt !== controller) {
      return
    }
    const lost =
      renewable &&
      (!portOpen || attemptDisconnected || (attemptPort !== 0 && attemptPort !== portGeneration))
    if (!lost) {
      ended(attempt)
      return
    }
    if (!notifiedLost) {
      notifiedLost = true
      onLost?.()
      if (disposed) {
        return
      }
    }
    if (portOpen) {
      start()
    } else {
      waitingForPort = true
    }
  }

  function start(): void {
    if (disposed) {
      return
    }
    waitingForPort = false
    notifiedLost = false
    const attempt = new AbortController()
    controller = attempt
    attemptDisconnected = false
    attemptPort = portOpen ? portGeneration : 0
    void callDocument(
      BACKEND_RUNTIME_SUBSCRIBE_METHOD,
      { ...args, subscriptionId },
      attempt.signal
    ).then(
      () => ended(attempt),
      () => rejected(attempt)
    )
  }

  const renewal: ActiveRenewal = {
    onPortOpen(generation: number): void {
      if (disposed) {
        return
      }
      if (waitingForPort) {
        start()
      } else if (attemptPort === 0) {
        attemptPort = generation
      }
    },
    onDisconnect(): void {
      if (disposed) {
        return
      }
      attemptDisconnected = true
    }
  }

  if (renewable) {
    activeRenewals.add(renewal)
  }
  start()

  return {
    unsubscribe,
    sendBinary() {
      throw new Error('Local runtime subscriptions do not accept binary input')
    }
  }
}
