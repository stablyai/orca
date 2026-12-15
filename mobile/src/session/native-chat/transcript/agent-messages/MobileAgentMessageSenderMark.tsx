import { Bot, SquareTerminal } from 'lucide-react-native'
import type { AgentMessageSource } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import { agentMessageSenderIsSelfNamed } from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import type { useMobileAgentMessageView } from './mobile-agent-message-context'
import { EVENT_GLYPH_SIZE } from '../messages/MobileNativeChatEventRow'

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
    <MobileAgentIcon agentId={agentType} size={EVENT_GLYPH_SIZE} />
  ) : agentMessageSenderIsSelfNamed(sender) ? (
    <SquareTerminal size={EVENT_GLYPH_SIZE} color={colors.textMuted} strokeWidth={2} />
  ) : (
    <Bot size={EVENT_GLYPH_SIZE} color={colors.textMuted} strokeWidth={2} />
  )
}
