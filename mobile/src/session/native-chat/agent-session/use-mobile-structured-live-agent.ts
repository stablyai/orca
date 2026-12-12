import { useCallback } from 'react'
import { isStructuredAgentId } from '../../../../../src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { isAgentSessionProviderSwitchReleased } from '../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { StructuredAgentSessionHostSupport } from './mobile-structured-agent-session-host-support'
import { mobileStructuredSendTargetSelection } from './mobile-structured-agent-switch-picks'
import { useMobileStructuredSessionHostAgent } from './use-mobile-structured-session-host-execution'
import { structuredChatTranscriptIdentity } from '../transcript/persistence/mobile-native-chat-transcript-store'

/** The agent a chat runs now. The tab names the agent it started on; after a switch only the
 *  host's report is current, so it wins once switching is on. Callers keep the tab's agent for the
 *  transcript's identity and use this for everything that talks to the agent. */
export function useMobileStructuredLiveAgent(args: {
  agent: string | null
  client: RpcClient | null
  sessionId: string | null
  enabled: boolean
  hostSupport: Pick<
    StructuredAgentSessionHostSupport,
    'statusFeed' | 'switchProvider' | 'switchPicks'
  > | null
}): {
  agent: string | null
  /** What a send adds for switching: see `mobileStructuredSwitchSendFields`. */
  switchFields: () => ReturnType<typeof mobileStructuredSwitchSendFields>
  live: {
    liveAgent: string | null
    /** The agent the host reports, which the switch control waits for. */
    switchAgent: string | null
    /** The chat whose pick this phone's sends carry; null where it only follows a switch. */
    switchSessionId: string | null
  }
} {
  const switches =
    args.hostSupport?.switchProvider === true && isAgentSessionProviderSwitchReleased()
  const hostAgent = useMobileStructuredSessionHostAgent({
    client: args.client,
    sessionId: args.sessionId,
    enabled: switches && args.enabled
  })
  const reported = (switches && hostAgent) || null
  const agent = reported ?? args.agent
  const switchSessionId =
    switches && args.hostSupport?.switchPicks !== false ? args.sessionId : null
  const switchFields = useCallback(
    // No pick goes out before the host reports the agent: the control that shows it waits too.
    () => mobileStructuredSwitchSendFields(switches, agent, reported ? switchSessionId : null),
    [switches, agent, reported, switchSessionId]
  )
  return { agent, switchFields, live: { liveAgent: agent, switchAgent: reported, switchSessionId } }
}

/** A chat's transcript identity, which keeps the tab's agent, and the live agent everything that
 *  talks to the agent follows. */
export function useMobileStructuredChatAgents(
  args: Parameters<typeof useMobileStructuredLiveAgent>[0],
  sourceIdentity: string
): { agent: string | null; sessionKey: string } {
  return {
    agent: useMobileStructuredLiveAgent(args).agent,
    sessionKey: structuredChatTranscriptIdentity(sourceIdentity, args.agent, args.sessionId)
  }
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
  const target = sessionId ? mobileStructuredSendTargetSelection(sessionId) : undefined
  return {
    // As desktop: the host's strict schema takes only a structured agent id.
    ...(isStructuredAgentId(agent) ? { optionsAgent: agent } : {}),
    ...(target ? { targetSelection: target } : {})
  }
}
