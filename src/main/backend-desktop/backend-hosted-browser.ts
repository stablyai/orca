import type { HostedServer } from '#shared/backend/backend-hosted-browser'
import type { BrowserNetworkExecutionHost } from '#shared/browser/client-hosting/browser-network-execution-host'
import type { BrowserHostLeaseAuthority } from '#shared/browser/client-hosting/browser-client-host-protocol'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { PairedRuntimeTunnelSubscribe } from '../browser/network/execution-routes/paired-runtime-browser-network-transport'
import type { BrowserClientNetworkRoute } from '../browser/network/client-routes/browser-client-network-route-registry'
import {
  assertBrowserClientNetworkRouteAddress,
  sameBrowserClientNetworkRouteAddress,
  type BrowserClientNetworkRouteAddress as Address
} from '../browser/network/client-routes/browser-client-network-route-address'
import {
  setBrowserRouteProxy,
  type BrowserRouteViewer
} from '../browser/routing/sessions/browser-route-session-policy'
import { cutBrowserSession } from '../browser/sessions/requests/browser-session-request-gate'
import { isOwnAppProcess } from '../browser/network/tunnels/remote-browser-socks-client-owner'
import { openHostedHandle } from './backend-hosted-browser-control'

export function hostedLease({
  environmentId,
  pairingRevision
}: HostedServer): PairedRuntimeTunnelSubscribe {
  return async (_method, params, timeoutMs, callbacks, options) => {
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
          case 'ownsProcess':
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
      const result = await handle.call<string | { code: string; message: string }>({
        op: 'lease',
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
  let closed = false
  let held = false
  let generation = 0
  const sessions = new Map<Electron.Session, (() => void) | undefined>()
  function cut(session: Electron.Session) {
    sessions.set(session, sessions.get(session) ?? cutBrowserSession(session))
    // TURN over TCP skips webRequest. Port 0: nobody can listen there. Set again even if another cut interrupted a restore.
    const attempt = generation
    void setBrowserRouteProxy(session, 0, 'own-computer').catch((error: Error) => {
      if (!closed && held && attempt === generation && sessions.has(session)) {
        unavailable(error)
      }
    })
    void session.closeAllConnections().catch(() => {})
  }
  function suspend() {
    generation++
    held = true
    pending = undefined
    for (const session of sessions.keys()) {
      cut(session)
    }
  }
  async function connect() {
    if (closed) {
      throw new Error('Browser route closed')
    }
    const attempt = generation
    const existing = handle?.live()
    if (!existing) {
      handle = openHostedHandle({
        lost: suspend,
        receive(event) {
          if (event.op === 'ownsProcess') {
            return isOwnAppProcess(event.pid)
          }
          if (event.op === 'unavailable' || event.op === 'closed') {
            suspend()
            unavailable(new Error(event.op === 'closed' ? 'Browser route closed' : event.message))
          }
          return false
        }
      })
    }
    const owner = handle!
    try {
      const next = await owner.call<Address | { occupied: true }>(
        existing
          ? { op: 'reconnect' }
          : {
              op: 'route',
              environmentId,
              pairingRevision,
              lease,
              executionHost,
              port: address?.port
            }
      )
      if ('occupied' in next) {
        const error = new Error('Browser network route port is already in use')
        if (!closed && owner.live() && generation === attempt) {
          closed = true
          unavailable(error)
        }
        throw error
      }
      assertBrowserClientNetworkRouteAddress(next)
      if (address && !sameBrowserClientNetworkRouteAddress(address, next)) {
        throw new Error('browser_client_network_route_address_changed')
      }
      const assertCurrent = () => {
        if (closed || !owner.live() || owner !== handle || generation !== attempt) {
          throw new Error('Browser route superseded')
        }
      }
      assertCurrent()
      if (held) {
        for (const session of sessions.keys()) {
          await setBrowserRouteProxy(session, next.port, viewer)
          assertCurrent()
        }
      }
      address = next
      held = false
      for (const [session, release] of sessions) {
        release?.()
        sessions.set(session, undefined)
      }
      return next
    } catch (error) {
      if (!closed && held && generation === attempt && owner === handle) {
        suspend()
      }
      if (!existing && owner === handle) {
        await owner.close().catch(() => {})
      }
      throw error
    }
  }
  function start() {
    if (!pending) {
      const opening = connect().finally(() => {
        if (pending === opening) {
          pending = undefined
        }
      })
      pending = opening
    }
    return pending
  }
  return {
    start,
    reconnect: start,
    bindSession(session) {
      sessions.set(session, undefined)
      if (held) {
        cut(session)
      }
      return () => {
        sessions.get(session)?.()
        sessions.delete(session)
      }
    },
    suspend() {
      suspend()
      if (handle?.live()) {
        void handle.call({ op: 'suspend' }).catch(() => {})
      }
    },
    async close() {
      closed = true
      suspend()
      await handle?.close()
    }
  }
}
