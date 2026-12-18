import type { AgentMessageSenderView } from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import { tuiAgentDisplayName } from '../../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'

// The name Topo gives a worker it launched for a task, when the agent named it nothing better.
const LAUNCH_NAME = /^(?:worker-)?task_[0-9a-f]{6,}$/i

/** A worker named only by its launch id reads by its agent ("Claude worker"); any other name stands. */
export function mobileAgentMessageReadableName(
  name: string | null,
  agentType: AgentMessageSenderView['agentType'],
  t: Translate
): string | null {
  if (!name || !agentType || !LAUNCH_NAME.test(name)) {
    return name
  }
  const agent = tuiAgentDisplayName(agentType) ?? agentType
  return t('chat.agentMessage.agentWorker', '{{agent}} worker', { agent })
}

export function useMobileAgentMessageReadableName(
  name: string | null,
  agentType: AgentMessageSenderView['agentType']
): string | null {
  return mobileAgentMessageReadableName(name, agentType, useMobileTranslation())
}
