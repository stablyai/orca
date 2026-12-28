import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  MOBILE_BROWSER_TUNNEL_METHOD,
  type MobileBrowserTunnelEvent
} from '../../../src/shared/browser/network/tunnels/mobile-browser-tunnel-protocol'
import { OrcaProxiedBrowser } from '../../modules/orca-proxied-browser/src'
import { translate } from '../i18n/mobile-i18n'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { bridgeProxiedBrowserToTunnel, proxiedBrowserStoreId } from './mobile-browser-local-proxy'
import { MobileBrowserTunnelClient } from './mobile-browser-tunnel-client'
import { errorMessage } from '../../../src/shared/errors/error-message'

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
      subscriptionId: result.subscriptionId,
      ...('networkKey' in result && typeof result.networkKey === 'string'
        ? { networkKey: result.networkKey }
        : {})
    }
  }
  return null
}

export function canRenderBrowserLocally(client: RpcClient | null): boolean {
  // The logical client always has a channel; it carries frames only while the active socket does.
  const tunnel = client?.browserTunnel
  return (
    tunnel !== undefined &&
    (tunnel.isAvailable?.() ?? true) &&
    OrcaProxiedBrowser?.isSupported() === true
  )
}

/** canRenderBrowserLocally, re-read when the connection moves, e.g. to the relay, which carries no tunnel frames. */
export function useCanRenderBrowserLocally(client: RpcClient | null): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const stopState = client?.onStateChange(onChange)
      const stopPath = client?.onConnectionPathChange?.(onChange)
      return () => {
        stopState?.()
        stopPath?.()
      }
    },
    [client]
  )
  return useSyncExternalStore(subscribe, () => canRenderBrowserLocally(client))
}

// Each mounted pane gets its own proxy: proxy events carry only the key, so two bridges on one key would both answer
// one connection. Cookies stay per host and network through the store id.
let lastProxyInstance = 0

// The host holds one tunnel per connection and frees it a moment after the phone lets go, so a pane that takes over
// from another (full screen, a network switch) asks again briefly instead of failing.
const TUNNEL_BUSY = 'binary_handler_mode_conflict'
const TUNNEL_BUSY_RETRY_MS = 250
const TUNNEL_BUSY_RETRIES = 8

const STARTING: MobileBrowserLocalTunnel = { status: 'starting' }

// The tunnel's state, with what it was started for.
type TunnelRun = {
  client: RpcClient | null
  hostId: string
  workspaceId: string
  state: MobileBrowserLocalTunnel
}

function isRunFor(
  run: TunnelRun | null,
  client: RpcClient | null,
  hostId: string,
  workspaceId: string
): run is TunnelRun {
  return run?.client === client && run.hostId === hostId && run.workspaceId === workspaceId
}

/** Runs a proxy and tunnel to this host while a local browser pane is mounted. */
export function useMobileBrowserLocalTunnel(
  client: RpcClient | null,
  hostId: string,
  workspaceId: string,
  enabled: boolean
): MobileBrowserLocalTunnel {
  const [run, setRun] = useState<TunnelRun | null>(null)
  // Bumped to start the proxy and tunnel over.
  const [restarts, setRestarts] = useState(0)
  // Busy answers to the current attempt to get the host's tunnel; a new attempt starts from zero.
  const busy = useRef({ tries: 0, retrying: false })
  const supported = enabled && canRenderBrowserLocally(client)

  useEffect(() => {
    let disposed = false
    const setState = (
      next: (current: MobileBrowserLocalTunnel) => MobileBrowserLocalTunnel
    ): void => {
      // An answer to a tunnel that was let go must not replace the state of the one after it.
      if (!disposed) {
        setRun((last) => ({
          client,
          hostId,
          workspaceId,
          state: next(isRunFor(last, client, hostId, workspaceId) ? last.state : STARTING)
        }))
      }
    }
    if (!busy.current.retrying) {
      busy.current.tries = 0
    }
    busy.current.retrying = false
    const channel = client?.browserTunnel
    const native = OrcaProxiedBrowser
    if (!supported || !client || !channel || !native) {
      setState(() => ({ status: 'unavailable' }))
      return
    }
    setState(() => STARTING)
    const proxyKey = `${hostId}#${++lastProxyInstance}`
    let retry: ReturnType<typeof setTimeout> | undefined
    let stopBridge = (): void => {}
    // A web view's store is fixed when it is created, so the pane waits for the host to name the network.
    let storeId: string | null = null
    let proxyStarted = false
    const readyOnceBothAnswered = (): void => {
      const id = storeId
      if (proxyStarted && id !== null) {
        setState((current) =>
          current.status === 'failed' ||
          (current.status === 'ready' && current.proxyKey === proxyKey && current.storeId === id)
            ? current
            : { status: 'ready', proxyKey, storeId: id }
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
            busy.current.tries < TUNNEL_BUSY_RETRIES
          ) {
            retry ??= setTimeout(() => {
              busy.current = { tries: busy.current.tries + 1, retrying: true }
              setRestarts((count) => count + 1)
            }, TUNNEL_BUSY_RETRY_MS)
          } else if (event?.type === 'error') {
            setState(() => ({ status: 'failed', message: event.message }))
          } else if (event?.type === 'ready') {
            const named = proxiedBrowserStoreId(hostId, event.networkKey)
            if (disposed || (storeId !== null && storeId !== named)) {
              // A reconnect reached another network. The open page belongs to the old one, so its requests must not
              // go out here: start over instead of adopting this tunnel.
              if (!disposed) {
                setRestarts((count) => count + 1)
              }
              return
            }
            storeId = named
            busy.current.tries = 0
            onEvent(event)
            readyOnceBothAnswered()
          } else if (event) {
            onEvent(event)
          }
        }),
      onClosed: () =>
        setState(() => ({
          status: 'failed',
          message: translate('browser.localTunnel.hostClosed', 'the host closed the tunnel')
        }))
    })
    native
      .startProxy(proxyKey)
      .then(() => {
        if (disposed) {
          void native.stopProxy(proxyKey)
          return
        }
        stopBridge = bridgeProxiedBrowserToTunnel(native, proxyKey, tunnel).stop
        proxyStarted = true
        readyOnceBothAnswered()
      })
      .catch((error: unknown) => {
        setState(() => ({
          status: 'failed',
          message: errorMessage(error)
        }))
      })
    return () => {
      disposed = true
      clearTimeout(retry)
      stopBridge()
      tunnel.close()
      void native.stopProxy(proxyKey)
    }
  }, [client, hostId, workspaceId, supported, restarts])

  // Until the effect runs, the last state is still another workspace's: its proxy must not load this one's page.
  return isRunFor(run, client, hostId, workspaceId) ? run.state : STARTING
}
