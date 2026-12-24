import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { useBotChatPersona } from '../../bots/bot-chat-persona'
import { NativeChatEmptyState } from './NativeChatEmptyState'
import { NativeChatInstallHero } from './NativeChatInstallHero'
import type { NativeChatInstallSlotState } from './NativeChatInstallSlot'
import type { BotChatHome } from '../../bots/bot-workspace'

export function NativeChatEmptyPane(props: {
  slot: NativeChatInstallSlotState
  agent: AgentType
  home: BotChatHome | null
}): React.JSX.Element {
  const { slot, agent, home } = props
  const t = useTranslate()
  const persona = useBotChatPersona(home)
  const qwenWork =
    agent === 'qwenwork'
      ? {
          icon: <AgentIcon agent="qwenwork" className="size-10" />,
          name: structuredAgentLabel(agent),
          subtitle: t(
            'components.native-chat.qwenWorkWelcome',
            'Choose a model from QwenWork desktop, then send a message.'
          )
        }
      : null
  return slot.kind === 'install' ? (
    <NativeChatInstallHero slot={slot} agentLabel={structuredAgentLabel(agent)} />
  ) : (
    <NativeChatEmptyState kind="empty" agent={agent} persona={persona ?? qwenWork} />
  )
}
