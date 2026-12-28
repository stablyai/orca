import type { BrowserNetworkExecutionHost } from '#shared/browser/client-hosting/browser-network-execution-host'
import type { BrowserNetworkTunnelOpen } from '#shared/browser/network/tunnels/browser-network-tunnel-protocol'
import type { BrowserNetworkTunnelSocket } from '../tunnels/browser-network-tunnel-stream-state'

export type BrowserNetworkExecutionRoute = {
  key: string
  /** The host refuses to forward beyond its own loopback and no relay could run there. */
  forwardingBlocked?: boolean
  connect: (target: BrowserNetworkTunnelOpen) => BrowserNetworkTunnelSocket
  whenInvalidated?: Promise<void>
  isValid: () => boolean
  close: () => void | Promise<void>
}

export type BrowserNetworkExecutionRouteContext = {
  executionHost: BrowserNetworkExecutionHost
  /** Granted only by the local SSH browser owner. A paired tunnel lease never includes it. */
  allowSshCredentialPrompts?: boolean
  /** Only local requests waiting on this route share its setup time. */
  trackSshCredentialWait?: (elapsedMs: () => number) => void
  runtimeId: string
  runtimeRevision: number
  signal?: AbortSignal
}

export type BrowserNetworkExecutionRouteResolver = (
  context: BrowserNetworkExecutionRouteContext
) => Promise<BrowserNetworkExecutionRoute>
