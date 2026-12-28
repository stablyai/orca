import { useMemo } from 'react'
import {
  AGENT_CLI_UPDATE_MOBILE_RUNTIME_CAPABILITY,
  type AgentCliUpdateAgent
} from '../../../../../../src/shared/agent-launch/installation/agent-cli-update'
import { useOptionalHostProtocolGates } from '../../../../components/host-connection/host-protocol-gates-context'
import {
  checkHostAgentCliUpdates,
  runHostAgentCliUpdate
} from '../../../../host-screen/identity/updates/host-agent-cli-updates'
import { triggerError } from '../../../../platform/haptics/haptics'
import { useWorkspaceOnPairedHost } from '../../../../navigation/workspace-execution-host'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { MobileNativeChatNoticeView } from './mobile-native-chat-notice-context'

/** Wires an in-chat CLI update action when this chat runs on a paired host that supports it. */
export function useMobileChatCliUpdate(input: {
  client: RpcClient | null
  connState: ConnectionState
}): MobileNativeChatNoticeView['cliUpdate'] {
  const gates = useOptionalHostProtocolGates()
  const onPairedHost = useWorkspaceOnPairedHost()
  const hostId = gates?.hostId
  const statusPending = gates?.statusPending === true
  const statusReadable = gates?.statusReadable === true
  const supported =
    gates?.hostCapabilities.includes(AGENT_CLI_UPDATE_MOBILE_RUNTIME_CAPABILITY) === true
  const { client } = input
  const online = input.connState === 'connected' && client !== null
  // Keep paired-host RPC card mounted across temporary disconnects or pending capability probes
  // so in-flight / completed state never drops into the terminal fallback.
  const settledWithoutRpc = statusReadable && !statusPending && !supported
  return useMemo(() => {
    if (onPairedHost && hostId && !settledWithoutRpc) {
      return {
        kind: 'rpc' as const,
        hostId,
        online,
        ready: supported && !statusPending,
        check: () => {
          if (client) {
            void checkHostAgentCliUpdates(hostId, client)
          }
        },
        run: async (agent: AgentCliUpdateAgent) => {
          // The update no longer buzzes on its own; the card that started it does.
          if (client && (await runHostAgentCliUpdate(hostId, client, agent))) {
            triggerError()
          }
        }
      }
    }
    return { kind: 'terminal' as const, online }
  }, [onPairedHost, hostId, settledWithoutRpc, online, supported, statusPending, client])
}
