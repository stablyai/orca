import { connect, type Socket, type TcpSocketConnectOpts } from 'node:net'
import type { BrowserNetworkTunnelOpen } from '../../../../shared/browser/network/tunnels/browser-network-tunnel-protocol'
import { BROWSER_NETWORK_TUNNEL_CONNECT_TIMEOUT_MS } from './browser-network-tunnel-stream-state'

const MIN_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS = 10
// Node 24 defaults to 250ms, aborting dual-stack IPv4 SYN handshakes on >250ms RTT links.
export const BROWSER_NETWORK_TUNNEL_ADDRESS_ATTEMPT_TIMEOUT_MS = 1_000

export type BrowserNetworkSocketConnectOptions = Omit<
  TcpSocketConnectOpts,
  'host' | 'port' | 'allowHalfOpen'
> & {
  connectTimeoutMs?: number
}

function resolveAttemptTimeoutMs(
  requestedMs: number | undefined,
  connectTimeoutMs: number = BROWSER_NETWORK_TUNNEL_CONNECT_TIMEOUT_MS
): number {
  const maxAttemptMs = Number.isFinite(connectTimeoutMs)
    ? Math.max(MIN_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS, Math.floor(connectTimeoutMs))
    : BROWSER_NETWORK_TUNNEL_ADDRESS_ATTEMPT_TIMEOUT_MS
  const baseMs =
    requestedMs !== undefined && Number.isFinite(requestedMs)
      ? Math.max(MIN_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS, Math.floor(requestedMs))
      : BROWSER_NETWORK_TUNNEL_ADDRESS_ATTEMPT_TIMEOUT_MS
  return Math.min(baseMs, maxAttemptMs)
}

export function connectBrowserNetworkSocket(
  target: BrowserNetworkTunnelOpen,
  options: BrowserNetworkSocketConnectOptions = {}
): Socket {
  const { connectTimeoutMs, autoSelectFamilyAttemptTimeout, ...socketOptions } = options
  const familyForced = socketOptions.family === 4 || socketOptions.family === 6
  const autoSelectFamily = familyForced ? false : (socketOptions.autoSelectFamily ?? true)
  return connect({
    ...socketOptions,
    host: target.host,
    port: target.port,
    allowHalfOpen: true,
    autoSelectFamily,
    ...(autoSelectFamily
      ? {
          autoSelectFamilyAttemptTimeout: resolveAttemptTimeoutMs(
            autoSelectFamilyAttemptTimeout,
            connectTimeoutMs
          )
        }
      : {})
  })
}

// Settle on connect so an immediate dial error (emitted on nextTick) cannot outrun its listener.
export function openConnectedSocket(
  endpoint: BrowserNetworkTunnelOpen,
  signal: AbortSignal,
  options?: BrowserNetworkSocketConnectOptions
): Promise<Socket> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('browser_tunnel_proxy_connect_abandoned'))
      return
    }
    const socket = connectBrowserNetworkSocket(endpoint, options)
    const abandon = (): void => {
      socket.destroy()
      reject(new Error('browser_tunnel_proxy_connect_abandoned'))
    }
    const fail = (error: Error): void => {
      signal.removeEventListener('abort', abandon)
      reject(error)
    }
    signal.addEventListener('abort', abandon, { once: true })
    socket.on('error', fail)
    // Keep fail attached: an error between connect and the caller's listeners must not go uncaught.
    socket.once('connect', () => {
      signal.removeEventListener('abort', abandon)
      resolve(socket)
    })
  })
}
