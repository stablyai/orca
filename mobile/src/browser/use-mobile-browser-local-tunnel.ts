import { useEffect, useRef, useState } from 'react'
import {
  MOBILE_BROWSER_TUNNEL_METHOD,
  type MobileBrowserTunnelEvent
} from '../../../src/shared/browser/network/tunnels/mobile-browser-tunnel-protocol'
import { OrcaProxiedBrowser } from '../../modules/orca-proxied-browser/src'
import { errorMessage } from '../../../src/shared/errors/error-message'
import { translate } from '../i18n/mobile-i18n'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { bridgeProxiedBrowserToTunnel, proxiedBrowserStoreId } from './mobile-browser-local-proxy'
import { MobileBrowserTunnelClient } from './mobile-browser-tunnel-client'

export type MobileBrowserLocalTunnel =
  // This phone, app build or connection cannot draw pages itself; stream them instead.
  | { status: 'unavailable' }
  | { status: 'starting' }
  | { status: 'ready'; proxyKey: string; storeId: string }
  | { status: 'failed'; message: string }

function tunnelEvent(
  result: unknown
): MobileBrowserTunnelEvent | { type: 'error'; message: string } | null {
  if (!result || typeof result !== 'object' || !('type' in result)) {
    return null
  }
  if (result.type === 'error') {
    const message = 'message' in result && typeof result.message === 'string' ? result.message : ''
    return { type: 'error', message }
  }
  if (!('tunnelGeneration' in result) || typeof result.tunnelGeneration !== 'number') {
    return null
  }
  if (result.type === 'closed') {
    return { type: 'closed', tunnelGeneration: result.tunnelGeneration }
  }
  if (
    result.type === 'ready' &&
    'subscriptionId' in result &&
    typeof result.subscriptionId === 'string'
  ) {
    return {
      type: 'ready',
      tunnelGeneration: result.tunnelGeneration,
      subscriptionId: result.subscriptionId
    }
  }
  return null
}

export function canRenderBrowserLocally(client: RpcClient | null): boolean {
  return !!client?.browserTunnel && OrcaProxiedBrowser?.isSupported() === true
}

// Each mounted pane gets its own proxy: proxy events carry only the key, so two bridges on one key would both answer
// one connection. Cookies stay per host through the store id.
let lastProxyInstance = 0

// The host holds one tunnel per connection and frees it a moment after the phone lets go, so a pane that takes over
// from another (full screen, a network switch) asks again briefly instead of failing.
const TUNNEL_BUSY = 'binary_handler_mode_conflict'
const TUNNEL_BUSY_RETRY_MS = 250
const TUNNEL_BUSY_RETRIES = 8

const STARTING: MobileBrowserLocalTunnel = { status: 'starting' }
const UNAVAILABLE: MobileBrowserLocalTunnel = { status: 'unavailable' }

type TunnelScope = {
  client: RpcClient | null
  hostId: string
  workspaceId: string
  supported: boolean
}

function sameScope(a: TunnelScope, b: TunnelScope): boolean {
  return (
    a.client === b.client &&
    a.hostId === b.hostId &&
    a.workspaceId === b.workspaceId &&
    a.supported === b.supported
  )
}

/** Runs a proxy and tunnel to this host while a local browser pane is mounted. */
export function useMobileBrowserLocalTunnel(
  client: RpcClient | null,
  hostId: string,
  workspaceId: string,
  enabled: boolean
): MobileBrowserLocalTunnel {
  const [owned, setState] = useState<{
    scope: TunnelScope | null
    tunnel: MobileBrowserLocalTunnel
  }>({ scope: null, tunnel: { status: 'starting' } })
  // Bounded per activation: a pane that connected, or a new host, workspace or switch, starts a fresh budget.
  const busyRetries = useRef(0)
  const [retryAttempt, setRetryAttempt] = useState(0)
  const supported = enabled && canRenderBrowserLocally(client)
  const scope: TunnelScope = { client, hostId, workspaceId, supported }

  useEffect(() => {
    busyRetries.current = 0
  }, [client, hostId, workspaceId, supported])

  useEffect(() => {
    const effectScope: TunnelScope = { client, hostId, workspaceId, supported }
    const channel = client?.browserTunnel
    const native = OrcaProxiedBrowser
    if (!supported || !client || !channel || !native) {
      setState({ scope: effectScope, tunnel: { status: 'unavailable' } })
      return
    }
    const set = (tunnel: MobileBrowserLocalTunnel): void => setState({ scope: effectScope, tunnel })
    set({ status: 'starting' })
    const proxyKey = `${hostId}#${++lastProxyInstance}`
    let disposed = false
    let retry: ReturnType<typeof setTimeout> | undefined
    let stopBridge = (): void => {}
    // A web view may load only once this proxy runs and the host holds this tunnel: a busy host is not ready.
    let proxyUp = false
    let hostReady = false
    // Only a host-closed tunnel can come back: a replayed subscription reopens it; other failures stay.
    let hostClosedFailure: MobileBrowserLocalTunnel | null = null
    const markReady = (): void => {
      if (!disposed && proxyUp && hostReady) {
        setState((current) =>
          current.scope === effectScope &&
          ((current.tunnel.status === 'failed' && current.tunnel !== hostClosedFailure) ||
            current.tunnel.status === 'ready')
            ? current
            : {
                scope: effectScope,
                tunnel: { status: 'ready', proxyKey, storeId: proxiedBrowserStoreId(hostId) }
              }
        )
      }
    }
    const tunnel = new MobileBrowserTunnelClient({
      channel,
      subscribe: (onEvent) =>
        client.subscribe(MOBILE_BROWSER_TUNNEL_METHOD, { workspaceId }, (result) => {
          const event = tunnelEvent(result)
          if (
            event?.type === 'error' &&
            event.message === TUNNEL_BUSY &&
            busyRetries.current < TUNNEL_BUSY_RETRIES
          ) {
            retry ??= setTimeout(() => {
              busyRetries.current += 1
              setRetryAttempt((attempt) => attempt + 1)
            }, TUNNEL_BUSY_RETRY_MS)
          } else if (event?.type === 'error') {
            set({ status: 'failed', message: event.message })
          } else if (event) {
            onEvent(event)
            if (event.type === 'ready') {
              busyRetries.current = 0
              hostReady = true
              markReady()
            }
          }
        }),
      onClosed: () => {
        // Only the host's next ready reopens it: a proxy starting meanwhile must not report it ready.
        hostReady = false
        hostClosedFailure = {
          status: 'failed',
          message: translate('browser.localTunnel.hostClosed', 'the host closed the tunnel')
        }
        set(hostClosedFailure)
      }
    })
    native
      .startProxy(proxyKey)
      .then(() => {
        if (disposed) {
          void native.stopProxy(proxyKey)
          return
        }
        stopBridge = bridgeProxiedBrowserToTunnel(native, proxyKey, tunnel).stop
        proxyUp = true
        markReady()
      })
      .catch((error: unknown) => {
        if (!disposed) {
          set({
            status: 'failed',
            message: errorMessage(error)
          })
        }
      })
    return () => {
      disposed = true
      clearTimeout(retry)
      stopBridge()
      tunnel.close()
      void native.stopProxy(proxyKey)
    }
  }, [client, hostId, workspaceId, supported, retryAttempt])

  // Until the effect restarts, a switched host or workspace must not see the last one's proxy.
  return owned.scope && sameScope(owned.scope, scope)
    ? owned.tunnel
    : supported
      ? STARTING
      : UNAVAILABLE
}
