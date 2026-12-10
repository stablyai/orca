import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'

/** A bot's Home Chat is moved to the bot's agent: `target` is the pick every send into it carries while it
 *  runs another agent; `switched` is told when a switch commits. */
export type BotHomeSwitch = {
  target: (
    sessionId: string,
    provider: AgentSessionRecord['provider']
  ) => StructuredAgentSessionTargetSelection | null
  switched: (sessionId: string, provider: AgentSessionRecord['provider']) => void
}

/** The send's pick, or the Home's owed one: a pick of another agent made in the chat stays. */
export function botHomeTargetSelection(
  deps: { botHomeSwitch?: BotHomeSwitch; isProviderSwitchReleased?: () => boolean },
  sessionId: string,
  record: AgentSessionRecord | null | undefined,
  picked: StructuredAgentSessionTargetSelection | undefined
): StructuredAgentSessionTargetSelection | undefined {
  if (!record || (picked && picked.agent !== record.provider)) {
    return picked
  }
  const released = deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
  return (released && deps.botHomeSwitch?.target(sessionId, record.provider)) || picked
}
