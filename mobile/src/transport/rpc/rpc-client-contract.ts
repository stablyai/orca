import type { BrowserTunnelFrameChannel } from './browser-tunnel-frame-channel'
import type { RpcStreamSubscribeOptions } from './rpc-client-stream-request'
import type { RelayHostReachability } from '../relay/relay-host-reachability'
import type { MobileConnectionPath } from '../connection/stable-logical-rpc-client'
import type { ConnectionState, ForegroundNudgeReason } from '../connection/connection-state'
import type { UnvalidatedRpcRequestPort } from './unvalidated-rpc-request-port'

type StreamingListener = (result: unknown) => void

// Holding a client also exposes the raw port, so the boundary inventory must cover client holders.
export type RpcClient = UnvalidatedRpcRequestPort & {
  requestRoute?: (params: unknown) => { client: RpcClient; intermediary?: RpcClient }
  subscribe: (
    method: string,
    params: unknown,
    onData: StreamingListener,
    options?: RpcStreamSubscribeOptions
  ) => () => void
  updateTerminalSubscriptionViewport: (
    terminal: string,
    viewport: { cols: number; rows: number }
  ) => void
  getState: () => ConnectionState
  getReconnectAttempt: () => number
  getLastConnectedAt: () => number | null
  getLastInboundAt?: () => number | null
  /** When part of a bundle download last arrived; null from a host that doesn't send parts. */
  getLastBulkPartAt?: () => number | null
  onInbound?: (listener: () => void) => () => void
  // Optional logical authority epoch for scoping cached work across migrateTo; physical clients need no counter.
  getGeneration?: () => number
  /** Canonical paired-host / execution-host cache scope this client targets. */
  getHostScope?: () => string | undefined
  // Logical clients name the path they use and the one they are dialing; physical clients have one path.
  getActivePath?: () => MobileConnectionPath
  getPendingPath?: () => MobileConnectionPath | null
  getRelayHostReachability?: () => RelayHostReachability
  onConnectionPathChange?: (listener: () => void) => () => void
  // A page's client: the status its shell's gate already proved, so the page need not ask again.
  getShellHostStatus?: () => unknown
  // True only when getShellHostStatus() is a full fresh desktop reply from this host mount (not an N-1 partial or stale seed).
  isShellHostStatusComplete?: () => boolean
  /** False when this transport would refuse an `envelope`; absent means it carries one. */
  carriesRpcEnvelope?: () => boolean
  /** Older web shells may forward RPC envelopes but drop the peer on navigation. */
  supportsWorkspacePeerRoutes?: () => boolean
  /** Current E2EE v2 session transcript hash when authenticated over v2; null on legacy or before ready. */
  getTranscriptHashB64?: () => string | null
  /** True when the current physical socket authenticated with an Ed25519 device key. */
  isDeviceKeyAuthenticated?: () => boolean
  /** Device id the current physical socket signed in with by key; null for bearer auth. */
  getAuthenticatedDeviceKeyId?: () => string | null
  onStateChange: (listener: (state: ConnectionState) => void) => () => void
  notifyForeground: (reason?: ForegroundNudgeReason) => void
  // False while no screen holds this client, so its timed reconnect retries pause.
  setHeld?: (held: boolean) => void
  // A screen opened this host: restart reconnect backoff and dial now if it is down.
  notifyDemand?: () => void
  // A caller that stopped hearing back asks for one decisive probe, so a silently dead socket ends in seconds.
  probeLivenessNow?: () => void
  // Absent where frames cannot reach the host directly, e.g. calls relayed to another server.
  browserTunnel?: BrowserTunnelFrameChannel
  // Settle every pending request before returning; only the physical sender knows which reached the wire.
  // Reject written requests with markRpcDeliveryUnknown: the host may already have executed them.
  close: () => void
}
