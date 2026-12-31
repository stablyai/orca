import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { HostedServer } from '#shared/backend/backend-hosted-browser'
import type { BrowserNetworkExecutionHost } from '#shared/browser/client-hosting/browser-network-execution-host'
import type { BrowserHostLeaseAuthority } from '#shared/browser/client-hosting/browser-client-host-protocol'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { PairedRuntimeTunnelSubscribe } from '../browser/network/execution-routes/paired-runtime-browser-network-transport'
import type { BrowserClientNetworkRoute } from '../browser/network/client-routes/browser-client-network-route-registry'
import {
  assertBrowserClientNetworkRouteAddress,
  type BrowserClientNetworkRouteAddress as Address
} from '../browser/network/client-routes/browser-client-network-route-address'
import {
  setBrowserRouteProxy,
  type BrowserRouteViewer
} from '../browser/routing/sessions/browser-route-session-policy'
import { cutBrowserSession } from '../browser/sessions/requests/browser-session-request-gate'
import { hostedBrowserAvailability, openHostedHandle } from './backend-hosted-browser-control'

export function hostedLease(
  { environmentId, pairingRevision }: HostedServer,
  pages?: { hostedPageIds(): string[]; hostsPage(id: string): boolean }
) {
  const subscribe: PairedRuntimeTunnelSubscribe = async (...args) => {
    const [, params, timeoutMs, callbacks, options] = args
    // The first event can beat the open reply. Deliver it only after the lease installs sendRequest.
    const ready = Promise.withResolvers<void>()
    const handle = openHostedHandle({
      lost: () => callbacks.onClose?.(),
      async receive(event) {
        await ready.promise
        if (!handle.live() || event.op === 'tunnel' || event.op === 'unavailable') {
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
      }
    })
    const close = () => {
      ready.resolve()
      void handle.close().catch(() => {})
    }
    try {
      const result = await handle.call<string | { code: string; message: string }>({
        op: 'lease',
        heldPages: pages?.hostedPageIds() ?? [],
        environmentId,
        pairingRevision,
        params,
        timeoutMs,
        clientCapabilities: options.clientCapabilities
      })
      if (typeof result !== 'string') {
        throw new RemoteRuntimeClientError(result.code, result.message)
      }
      return {
        requestId: result,
        close,
        sendBinary: () => false,
        activate: () => ready.resolve(),
        sendRequest: async (method, params, timeoutMs, idlePassive) => {
          const page =
            method === 'browser.clientHost.commandResult' &&
            params &&
            typeof params === 'object' &&
            'browserPageId' in params
              ? params.browserPageId
              : undefined
          const reply = await handle.call<
            RuntimeRpcResponse<unknown> | { code: string; message: string }
          >({
            op: 'request',
            membership:
              typeof page === 'string' && pages ? { page, held: pages.hostsPage(page) } : undefined,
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
  return Object.assign(subscribe, { availability: hostedBrowserAvailability })
}

export function hostedRoute(
  { environmentId, pairingRevision }: HostedServer,
  lease: BrowserHostLeaseAuthority,
  executionHost: BrowserNetworkExecutionHost,
  unavailable: (error: Error) => void,
  viewer: BrowserRouteViewer = 'own-computer'
): BrowserClientNetworkRoute {
  let handle: ReturnType<typeof openHostedHandle> | undefined
  let address: Address | undefined
  let pending: Promise<Address> | undefined
  let generation = 0
  let closed = false
  let cut: Promise<void> | undefined
  let tunnel: PromiseWithResolvers<boolean> | undefined
  const sessions = new Map<Electron.Session, (() => void) | undefined>()

  function suspend() {
    generation++
    pending = undefined
    tunnel?.resolve(false)
    tunnel = undefined
  }

  function disconnect() {
    suspend()
    address = undefined
    handle = undefined
    // TURN skips webRequest. Switch to port zero before closing any connections that slipped through.
    cut = Promise.all(
      [...sessions.keys()].map(async (session) => {
        sessions.set(session, sessions.get(session) ?? cutBrowserSession(session))
        try {
          await setBrowserRouteProxy(session, 0, 'own-computer')
        } finally {
          await session.closeAllConnections()
        }
      })
    ).then(() => {})
    void cut.catch(unavailable)
  }

  async function close() {
    closed = true
    const owner = handle
    if (owner) {
      disconnect()
    }
    try {
      await cut
    } finally {
      await owner?.close()
    }
  }

  async function connect() {
    if (closed) {
      throw new Error('Browser route closed')
    }
    const attempt = generation
    const existing = handle
    const owner = (handle ??= openHostedHandle({
      lost: disconnect,
      receive(event) {
        if (event.op === 'tunnel') {
          tunnel?.resolve(event.ready)
          tunnel = event.ready ? undefined : Promise.withResolvers<boolean>()
          if (tunnel) {
            tunnel.promise = withTimeout(tunnel.promise, 15_000, false)
          }
        } else if (event.op === 'unavailable' || event.op === 'closed') {
          void close().catch(() => {})
          unavailable(new Error(event.op === 'closed' ? 'Browser route closed' : event.message))
        }
      }
    }))
    let next: Address
    try {
      next = await owner.call<Address>(
        existing
          ? { op: 'reconnect' }
          : { op: 'route', environmentId, pairingRevision, lease, executionHost }
      )
      assertBrowserClientNetworkRouteAddress(next)
    } catch (error) {
      if (!existing && handle === owner) {
        handle = undefined
        await owner.close().catch(() => {})
      }
      throw error
    }
    function assertCurrent() {
      if (closed || !owner.live() || generation !== attempt) {
        throw new Error('Browser route superseded')
      }
    }
    assertCurrent()
    if (cut) {
      await cut
      assertCurrent()
      await Promise.all(
        [...sessions.keys()].map((session) => setBrowserRouteProxy(session, next.port, viewer))
      )
      assertCurrent()
      cut = undefined
      for (const [session, release] of sessions) {
        release?.()
        sessions.set(session, undefined)
      }
    }
    address = next
    return next
  }

  async function start() {
    const opening = (pending ??= connect())
    let result: Address
    try {
      result = await opening
    } catch (error) {
      if (pending === opening) {
        pending = undefined
      }
      throw error
    }
    while (tunnel) {
      if (!(await tunnel.promise)) {
        throw new Error('Browser tunnel unavailable')
      }
    }
    if (pending !== opening) {
      throw new Error('Browser route superseded')
    }
    return result
  }
  return {
    start,
    reconnect: start,
    proxyEndpoint: {
      host: '127.0.0.1',
      get port() {
        if (closed || !address) {
          throw new Error('Browser route disconnected')
        }
        return address.port
      },
      bindSession(session) {
        sessions.set(session, undefined)
        return () => {
          sessions.get(session)?.()
          sessions.delete(session)
        }
      }
    },
    suspend,
    close
  }
}
