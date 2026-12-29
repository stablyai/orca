import type {
  RemoteRuntimeTransportSubscription,
  RemoteRuntimeTransportSubscriptionCallbacks
} from '#shared/remote-runtime/requests/remote-runtime-subscription-contract'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { randomUUID } from 'node:crypto'
import {
  HOSTED_BROWSER,
  type HostedCall,
  type HostedBrowserQuery,
  type HostedBridgeEvent,
  type HostedPages,
  type HostedEvent
} from '#shared/backend/backend-hosted-browser'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'

type Listener = { receive(event: HostedEvent): unknown; lost(): void }
const listeners = new Map<string, Listener>()
let current: BackendPortRpc | undefined
let readiness = Promise.withResolvers<void>()

export function hostedBrowserReadiness(): Promise<void> {
  return readiness.promise
}

export function hostedBrowserDisconnected(control: BackendPortRpc): void {
  if (control !== current) {
    return
  }
  current = undefined
  readiness = Promise.withResolvers<void>()
  clearTimeout(retry)
  retry = undefined
  const previous = [...listeners.values()]
  listeners.clear()
  for (const listener of previous) {
    listener.lost()
  }
}

export const hostedSshRoutes = new Set<() => void>()

export function hostedBrowserReady(control: BackendPortRpc): void {
  if (current && current !== control) {
    hostedBrowserDisconnected(current)
  }
  current = control
  readiness.resolve()
  hostedBridge.receive({ op: 'bridgeReconcile' })
  for (const restart of hostedSshRoutes) {
    restart()
  }
  if (readPages) {
    publishPages()
  }
}

let readPages: (() => HostedPages) | undefined
let queued = false
let retry: ReturnType<typeof setTimeout> | undefined
export function hostedPagesChanged(read: () => HostedPages): void {
  readPages = read
  if (!current || queued) {
    return
  }
  queued = true
  queueMicrotask(() => {
    queued = false
    publishPages()
  })
}

function publishPages() {
  const control = current
  if (!control || !readPages) {
    return
  }
  clearTimeout(retry)
  retry = undefined
  void control.call(HOSTED_BROWSER, { op: 'pages', ...readPages() }).catch(() => {
    // A saturated control port can refuse a publication even while the core stays up.
    if (current === control && !retry) {
      retry = setTimeout(publishPages, 1000)
      retry.unref?.()
    }
  })
}

export function hostedBrowserEvent(control: BackendPortRpc, params: unknown): unknown {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Private backend control port, scoped to its own handles.
  const event = params as HostedEvent | HostedBridgeEvent
  if (control !== current) {
    return false
  }
  if (!('id' in event)) {
    return hostedBridge.receive(event)
  }
  return listeners.get(event.id)?.receive(event) ?? false
}

function disconnected() {
  return new RemoteRuntimeClientError('remote_runtime_unavailable', 'Browser host disconnected')
}

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never
export function openHostedHandle(listener: Listener) {
  const control = current
  if (!control) {
    throw disconnected()
  }
  const id = randomUUID()
  listeners.set(id, listener)
  const live = () => current === control && listeners.has(id)
  return {
    live,
    async call<T>(request: WithoutId<HostedCall>): Promise<T> {
      if (!live()) {
        throw disconnected()
      }
      try {
        const result = await control.call(HOSTED_BROWSER, { ...request, id })
        if (!live()) {
          throw disconnected()
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The private socket service answers the matching operation.
        return result as T
      } catch (error) {
        if (!live()) {
          throw disconnected()
        }
        throw error
      }
    },
    async close() {
      if (!live()) {
        return
      }
      listeners.delete(id)
      await control.call(HOSTED_BROWSER, { op: 'close', id })
    }
  }
}

export async function queryHostedBridge<T>(
  request: HostedBrowserQuery,
  signal?: AbortSignal
): Promise<T> {
  const control = current
  if (!control) {
    throw disconnected()
  }
  const result = await control.call(HOSTED_BROWSER, request, signal)
  if (current !== control) {
    throw disconnected()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Private core port answers the matching bridge query.
  return result as T
}

export async function openHostedSubscription(
  request:
    | Omit<Extract<HostedCall, { op: 'lease' }>, 'id'>
    | Omit<Extract<HostedCall, { op: 'bridge' }>, 'id'>,
  callbacks: RemoteRuntimeTransportSubscriptionCallbacks
): Promise<RemoteRuntimeTransportSubscription & { activate(): void }> {
  // The first event can beat the open reply. Deliver it only after the lease installs sendRequest.
  const ready = Promise.withResolvers<void>()
  const handle = openHostedHandle({
    lost: () => callbacks.onClose?.(),
    async receive(event) {
      await ready.promise
      if (!handle.live()) {
        return
      }
      switch (event.op) {
        case 'unavailable':
          return
        case 'response':
          return callbacks.onResponse(event.response)
        case 'error':
          return callbacks.onError(new RemoteRuntimeClientError(event.code, event.message))
        case 'closed':
          return callbacks.onClose?.(event.code, event.reason)
      }
    }
  })
  const close = () => {
    ready.resolve()
    void handle.close().catch(() => {})
  }
  try {
    const result = await handle.call<string | { code: string; message: string }>(request)
    if (typeof result !== 'string') {
      throw new RemoteRuntimeClientError(result.code, result.message)
    }
    return {
      requestId: result,
      close,
      sendBinary: () => false,
      activate: () => ready.resolve(),
      sendRequest: async (method, params, timeoutMs, idlePassive) => {
        const reply = await handle.call<
          RuntimeRpcResponse<unknown> | { code: string; message: string }
        >({
          op: 'request',
          method,
          params,
          timeoutMs,
          idlePassive
        })
        if (!('ok' in reply)) {
          throw new RemoteRuntimeClientError(reply.code, reply.message)
        }
        return reply
      }
    }
  } catch (error) {
    close()
    throw error
  }
}

let receiveBridgeEvent: ((event: HostedBridgeEvent) => void) | undefined

export const hostedBridge = {
  receive(event: HostedBridgeEvent) {
    if (!receiveBridgeEvent) {
      return false
    }
    receiveBridgeEvent(event)
    return true
  },
  async create() {
    const { createHostedBridge } = await import('./backend-hosted-bridge')
    return createHostedBridge(queryHostedBridge, openHostedSubscription, (listener) => {
      receiveBridgeEvent = listener
    })
  }
}
