import type { MutableRefObject } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { StructuredAgentSessionHostSupport } from './agent-session/mobile-structured-agent-session-host-support'
import type { useMobileNativeChatActiveResolution } from './conversation/use-mobile-native-chat-active-resolution'
import type { useMobileNativeChatSessionLane } from './conversation/use-mobile-native-chat-session-lane'

export type MobileNativeChatControllerArgs = Parameters<
  typeof useMobileNativeChatActiveResolution
>[0] & {
  botChat?: boolean
  itemLink?: Parameters<typeof useMobileNativeChatSessionLane>[0]['itemLink']
  client: RpcClient | null
  /** The route's paired host; differs from `client` only when a server executes the workspace. */
  pairedHostClient: RpcClient | null
  deviceTokenRef: MutableRefObject<string | null>
  nativeChatInputLeaseReady: boolean
  /** Live socket state; the lease collapses on disconnect but one render later. */
  connState: ConnectionState
  agentSessionHostSupport?: StructuredAgentSessionHostSupport | null
  hostCapabilities?: readonly string[] | null
  hostAppVersion?: string | null
  clientAppVersion?: string | null
  onSendError: Parameters<typeof useMobileNativeChatSessionLane>[0]['onSendError']
  // Any accepted chat write clears the held failure banner, including answers and permission replies.
  onQueuedEditNotice?: (message: string) => void
  onSendResolved: () => void
}
