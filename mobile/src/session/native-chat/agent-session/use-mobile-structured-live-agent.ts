import { isAgentSessionProviderSwitchReleased } from '../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { StructuredAgentSessionHostSupport } from './mobile-structured-agent-session-host-support'
import { mobileStructuredSendTargetSelection } from './mobile-structured-agent-switch-picks'
import { useMobileStructuredSessionHostAgent } from './use-mobile-structured-session-host-execution'

/** The agent a chat runs now. The tab names the agent it started on; after a switch only the
 *  host's report is current, so it wins once switching is on. */
export function useMobileStructuredLiveAgent(args: {
  agent: string | null
  client: RpcClient | null
  sessionId: string | null
  enabled: boolean
  hostSupport: Pick<StructuredAgentSessionHostSupport, 'statusFeed' | 'switchProvider'> | null
}): { agent: string | null; switches: boolean } {
  const switches =
    args.hostSupport?.switchProvider === true && isAgentSessionProviderSwitchReleased()
  const hostAgent = useMobileStructuredSessionHostAgent({
    client: args.client,
    sessionId: args.sessionId,
    enabled: switches && args.enabled && args.hostSupport?.statusFeed === true
  })
  return { agent: (switches && hostAgent) || args.agent, switches }
}

/** A send's switch fields: the agent its options were composed for, and a pick of another agent. */
export function mobileStructuredSwitchSendFields(
  switches: boolean,
  agent: string | null,
  sessionId: string | null
): { optionsAgent?: string; targetSelection?: { agent: string } } {
  if (!switches || !agent) {
    return {}
  }
  const target = sessionId ? mobileStructuredSendTargetSelection(sessionId, agent) : undefined
  return { optionsAgent: agent, ...(target ? { targetSelection: target } : {}) }
}
