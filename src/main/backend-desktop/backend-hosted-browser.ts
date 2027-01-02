import { randomUUID } from 'node:crypto'
import {
  HOSTED_BROWSER,
  type HostedCall,
  type HostedEvent,
  type HostedServer
} from '#shared/backend/backend-hosted-browser'
import { isForwardedCoreDisconnect } from '#shared/backend/backend-document-ipc'
import type { BackendSupervisor } from './backend-supervisor'
import type { BrowserNetworkExecutionHost } from '#shared/browser/client-hosting/browser-network-execution-host'
import type { BrowserHostLeaseAuthority } from '#shared/browser/client-hosting/browser-client-host-protocol'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { PairedRuntimeTunnelSubscribe } from '../browser/network/execution-routes/paired-runtime-browser-network-transport'
import type { BrowserClientNetworkRoute } from '../browser/network/client-routes/browser-client-network-route-registry'
import type { BrowserClientNetworkRouteAddress } from '../browser/network/client-routes/browser-client-network-route-address'

type Backend = Pick<
  BackendSupervisor,
  'callRuntimeControl' | 'onConnectionStateChanged' | 'getConnectionState'
>
type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never
type Receiver = (event: HostedEvent) => unknown
const receivers = new Map<string, Receiver>()

export function hostedBrowserEvent(params: unknown): unknown {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Private backend control port, one UUID per handle.
  const event = params as HostedEvent
  return receivers.get(event.id)?.(event) ?? false
}

function disconnected() {
  return new RemoteRuntimeClientError('remote_runtime_unavailable', 'Browser host disconnected')
}

function openHostedHandle(backend: Backend, receive: Receiver, lost: () => void) {
  const id = randomUUID()
  receivers.set(id, receive)
  const live = () => receivers.has(id)
  const disconnectedDuringCall = (error: unknown) =>
    !backend.getConnectionState().connected ||
    (error instanceof Error && isForwardedCoreDisconnect(error.message))
  let off: (() => void) | undefined
  return {
    live,
    async call<T>(request: WithoutId<HostedCall>, signal?: AbortSignal): Promise<T> {
      if (!live()) {
        throw disconnected()
      }
      const result = await backend
        .callRuntimeControl(HOSTED_BROWSER, { ...request, id }, signal, {
          holdUntilBack: request.op === 'lease'
        })
        .catch((error: unknown) => {
          if (signal?.aborted || !live() || disconnectedDuringCall(error)) {
            throw disconnected()
          }
          throw error
        })
      if (!live() || !backend.getConnectionState().connected) {
        throw disconnected()
      }
      off ??= backend.onConnectionStateChanged(({ connected }) => {
        if (!connected && receivers.delete(id)) {
          off?.()
          lost()
        }
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The private socket service answers the matching operation.
      return result as T
    },
    async close() {
      off?.()
      if (receivers.delete(id) && backend.getConnectionState().connected) {
        try {
          await backend.callRuntimeControl(HOSTED_BROWSER, { op: 'close', id })
        } catch (error) {
          if (!disconnectedDuringCall(error)) {
            throw error
          }
        }
      }
    }
  }
}

export function createHostedBrowserAdapters(backend: Backend) {
  return {
    hostedLease: (server: HostedServer) => hostedLease(backend, server),
    hostedRoute: (
      server: HostedServer,
      lease: BrowserHostLeaseAuthority,
      executionHost: BrowserNetworkExecutionHost,
      unavailable: (error: Error) => void
    ) => hostedRoute(backend, server, lease, executionHost, unavailable)
  }
}

function hostedLease(backend: Backend, { environmentId, pairingRevision }: HostedServer) {
  const subscribe: PairedRuntimeTunnelSubscribe = async (...args) => {
    const [, params, timeoutMs, callbacks, options] = args
    // The first event can beat the open reply. Deliver it only after the lease installs sendRequest.
    const ready = Promise.withResolvers<void>()
    const handle = openHostedHandle(
      backend,
      async (event) => {
        await ready.promise
        if (!handle.live() || event.op === 'unavailable') {
          return
        }
        switch (event.op) {
          case 'response':
            return callbacks.onResponse(event.response)
          case 'error':
            return callbacks.onError(new RemoteRuntimeClientError(event.code, event.message))
          case 'closed':
            return callbacks.onClose?.(event.code, event.reason)
        }
      },
      () => callbacks.onClose?.()
    )
    const close = () => {
      ready.resolve()
      void handle.close().catch(() => {})
    }
    try {
      const result = await handle.call<string | { code: string; message: string }>(
        {
          op: 'lease',
          environmentId,
          pairingRevision,
          params,
          timeoutMs,
          clientCapabilities: options.clientCapabilities
        },
        options.signal
      )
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

  return subscribe
}

function hostedRoute(
  backend: Backend,
  { environmentId, pairingRevision }: HostedServer,
  lease: BrowserHostLeaseAuthority,
  executionHost: BrowserNetworkExecutionHost,
  unavailable: (error: Error) => void
): BrowserClientNetworkRoute {
  let handle: ReturnType<typeof openHostedHandle> | undefined
  let opening: Promise<BrowserClientNetworkRouteAddress> | undefined
  let closed = false

  async function connect() {
    if (closed) {
      throw new Error('Browser route closed')
    }
    const owner = (handle ??= openHostedHandle(
      backend,
      (event) => {
        if ((event.op === 'unavailable' && opening) || event.op === 'closed') {
          unavailable(new Error(event.op === 'closed' ? 'Browser route closed' : event.message))
        }
      },
      () => {
        handle = undefined
        opening = undefined
      }
    ))
    const next = await owner.call<BrowserClientNetworkRouteAddress>({
      op: 'route',
      environmentId,
      pairingRevision,
      lease,
      executionHost
    })
    if (!next.certificate) {
      throw new Error('Browser route has no certificate')
    }
    return next
  }

  function start() {
    if (!opening) {
      const attempt = connect().catch((error: unknown) => {
        if (opening === attempt) {
          opening = undefined
        }
        throw error
      })
      opening = attempt
    }
    return opening
  }

  return {
    start,
    reconnect: start,
    suspend() {
      opening = undefined
      if (backend.getConnectionState().connected) {
        void handle?.call({ op: 'suspend' }).catch(() => {})
      }
    },
    async close() {
      closed = true
      opening = undefined
      await handle?.close()
    }
  }
}
