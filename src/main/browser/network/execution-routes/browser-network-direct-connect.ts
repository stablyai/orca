import { connect, isIP, type LookupFunction } from 'node:net'
import type { BrowserNetworkTunnelOpen } from '../../../../shared/browser/network/tunnels/browser-network-tunnel-protocol'
import { openConnectedSocket } from '../tunnels/browser-network-connected-socket'
import type { BrowserNetworkTunnelSocket } from '../tunnels/browser-network-tunnel-stream-state'
import { BrowserNetworkDeferredSocket } from './browser-network-deferred-socket'

export function connectBrowserNetworkDirectTarget(
  target: BrowserNetworkTunnelOpen,
  lookup?: LookupFunction
): BrowserNetworkTunnelSocket {
  if (isIP(target.host)) {
    return connect({ ...target, allowHalfOpen: true, lookup })
  }
  const socket = new BrowserNetworkDeferredSocket()
  const controller = new AbortController()
  socket.once('close', () => controller.abort())
  void openConnectedSocket(target, controller.signal, lookup).then(
    (connected) => socket.attach(connected),
    (error: unknown) => socket.fail(error instanceof Error ? error : new Error(String(error)))
  )
  return socket
}
