import { Bot, SquareTerminal } from 'lucide-react-native'
import type { AgentMessageSource } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import { agentMessageSenderIsSelfNamed } from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { Icon } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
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
  const colors = useUiColors()
  return agentType ? (
    <MobileAgentIcon agentId={agentType} size={16} />
  ) : agentMessageSenderIsSelfNamed(sender) ? (
    <Icon icon={SquareTerminal} size={16} color={colors.mutedForeground} />
  ) : (
    <Icon icon={Bot} size={16} color={colors.mutedForeground} />
  )
}
