import { Bot, SquareTerminal } from '../../../../components/icons/app-icons'
import type { AgentMessageSource } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import { agentMessageSenderIsSelfNamed } from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import type { useMobileAgentMessageView } from './mobile-agent-message-context'

type Sender = AgentMessageSource['senders'][number]

/** The sender's own agent mark; a script that named itself gets a command mark. */
export function MobileAgentMessageSenderMark({
  agentType,
  sender
}: {
  agentType: ReturnType<typeof useMobileAgentMessageView>['agentType']
  sender: Sender | undefined
}) {
  const colors = useMobileColors()
  return agentType ? (
    <MobileAgentIcon agentId={agentType} size={14} />
  ) : agentMessageSenderIsSelfNamed(sender) ? (
    <SquareTerminal size={14} color={colors.textMuted} strokeWidth={2} />
  ) : (
    <Bot size={14} color={colors.textMuted} strokeWidth={2} />
  )
}
