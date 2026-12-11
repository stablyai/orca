import type { BrowserHostLeaseAuthority } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import type { BrowserNetworkExecutionHost } from '../../../../shared/browser/client-hosting/browser-network-execution-host'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type { RemoteRuntimeSubscriptionOptions } from '../../../../shared/remote-runtime/requests/remote-runtime-subscription-contract'
import type { BrowserNetworkTunnelOutboundMemoryBudgetRegistry } from '../tunnels/browser-network-tunnel-outbound-memory-budget'
import type { LoopbackOnlyRoute } from './workspace-loopback-host'

export type PairedRuntimeBrowserNetworkRouteOptions = {
  environmentId?: string
  connection: PairedRuntimeConnection
  lease: BrowserHostLeaseAuthority
  executionHostRevision: number
  executionHost?: BrowserNetworkExecutionHost
  timeoutMs?: number
  subscription?: RemoteRuntimeSubscriptionOptions
  outboundMemoryBudgetRegistry?: BrowserNetworkTunnelOutboundMemoryBudgetRegistry
  maxStreamIdsPerTunnel?: number
  recoveryGraceMs?: number
  recoveryRetryDelayMs?: number
  onError?: (error: Error) => void
  /** The route stayed dark after bounded recovery; its pages cannot reach the network. */
  onUnavailable?: (error: Error) => void
  loopbackOnly?: LoopbackOnlyRoute // see workspace-loopback-host.ts
}
