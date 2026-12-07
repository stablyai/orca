import type { ComponentProps } from 'react'
import { SquareTerminal } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { PluginContributionIcon } from '@/components/plugins/PluginContributionIcon'
import { agentMessageSenderIsSelfNamed } from '../../../../../../shared/agent-session/view/messages/agent-message-presentation'
import type { AgentMessageSender } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { usePluginMessageSender } from './native-chat-plugin-message-sender'

/**
 * The avatar mark of a sender that is not a bot: an installed plugin's icon, the command mark of
 * a self-named sender, or the agent's icon.
 */
export function NativeChatAgentMessageSenderMark({
  sender,
  agentType
}: {
  sender: AgentMessageSender | undefined
  agentType: ComponentProps<typeof AgentTypeIcon>['agentType']
}): React.JSX.Element {
  const plugin = usePluginMessageSender(sender?.party.address)
  if (!agentType && !plugin && agentMessageSenderIsSelfNamed(sender)) {
    return <SquareTerminal className="size-3.5 text-muted-foreground" aria-hidden />
  }
  return (
    <PluginContributionIcon
      url={plugin?.iconUrl}
      className="size-3.5 rounded-sm"
      fallback={<AgentTypeIcon agentType={agentType} size={14} />}
    />
  )
}
