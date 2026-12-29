import type { HostedServer, HostedRoute } from '#shared/backend/backend-hosted-browser'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { PairedRuntimeTunnelSubscribe } from '../browser/network/execution-routes/paired-runtime-browser-network-transport'
import {
  assertBrowserClientNetworkRouteAddress,
  sameBrowserClientNetworkRouteAddress,
  type BrowserClientNetworkRouteAddress as Address
} from '../browser/network/client-routes/browser-client-network-route-address'
import {
  setBrowserRouteProxy,
  verifyBrowserRouteProxy,
  type BrowserRouteViewer
} from '../browser/routing/sessions/browser-route-session-policy'
import { cutBrowserSession } from '../browser/sessions/requests/browser-session-request-gate'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { hostedBrowserReadiness, openHostedHandle } from './backend-hosted-browser-control'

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
  request: HostedRoute,
  unavailable: (error: Error) => void,
  viewer: BrowserRouteViewer = 'own-computer',
  ssh?: { gone(): void; closeGuests(sessions: Iterable<Electron.Session>): Promise<void> }
) {
  let handle: ReturnType<typeof openHostedHandle> | undefined
  let address: Address | undefined
  let pending: Promise<Address> | undefined
  const closing = new AbortController()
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
  async function connect(): Promise<Address> {
    if (closed) {
      throw new Error('Browser route closed')
    }
    const attempt = generation
    const existing = handle?.live()
    if (!existing) {
      handle = openHostedHandle({
        lost: suspend,
        receive(event) {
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
      const next = await owner.call<Address | { occupied: true } | { gone: true }>(
        existing ? { op: 'reconnect' } : { ...request, port: address?.port }
      )
      const assertCurrent = () => {
        if (closed || !owner.live() || owner !== handle || generation !== attempt) {
          throw new Error('Browser route superseded')
        }
      }
      assertCurrent()
      if ('gone' in next) {
        if (request.op === 'sshRoute') {
          closed = true
          ssh?.gone()
        }
        throw new Error('browser_local_route_target_invalid')
      }
      if ('occupied' in next) {
        if (ssh && address) {
          await ssh.closeGuests(sessions.keys())
          assertCurrent()
          address = undefined
          void owner.close().catch(() => {})
          return await connect()
        }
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
      if (held) {
        for (const session of sessions.keys()) {
          await setBrowserRouteProxy(session, next.port, viewer)
          assertCurrent()
          if (ssh && !address) {
            await verifyBrowserRouteProxy(session, next, viewer)
            assertCurrent()
          }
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
    port() {
      if (closed || held || !address) {
        throw new Error('Browser route unavailable')
      }
      return address.port
    },
    async probeForwarding() {
      const result = await handle?.call<unknown>({ op: 'probe' })
      if (result !== 'ok' && result !== 'forwarding-blocked' && result !== 'ssh-unavailable') {
        throw new Error('browser_local_route_ssh_unavailable')
      }
      return result
    },
    async resume(timeout?: AbortSignal) {
      if (!held) {
        return
      }
      const signal = AbortSignal.any([closing.signal, timeout ?? AbortSignal.timeout(60_000)])
      while (held) {
        const ready = hostedBrowserReadiness()
        await waitForPromiseWithSignal(ready, signal)
        if (!held || ready !== hostedBrowserReadiness()) {
          continue
        }
        try {
          await waitForPromiseWithSignal(start(), signal)
        } catch (error) {
          // Retry only if the core changed while this open was pending.
          if (closed || ready === hostedBrowserReadiness()) {
            throw error
          }
        }
      }
    },
    bindSession(session: Electron.Session) {
      // Revisit a session rebound while a different profile's proxy is being restored.
      const release = sessions.get(session)
      sessions.delete(session)
      sessions.set(session, release)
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
      closing.abort()
      suspend()
      try {
        await handle?.close()
      } catch (error) {
        if (request.op !== 'sshRoute') {
          throw error
        }
        console.warn('[browser] Failed to close SSH route', error)
      }
    }
  }
}
