import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { useBotChatPersona } from '../../bots/chats/bot-chat-persona'
import { NativeChatEmptyState } from './NativeChatEmptyState'
import { NativeChatInstallHero, NativeChatTerminalInstallHero } from './NativeChatInstallHero'
import type { NativeChatInstallSlotState } from './NativeChatInstallSlot'
import type { BotChatHome } from '@/lib/bots/workspaces/bot-workspace'

export function NativeChatEmptyPane(props: {
  slot: NativeChatInstallSlotState
  agent: AgentType
  home: BotChatHome | null
}): React.JSX.Element {
  const { slot, agent, home } = props
  const persona = useBotChatPersona(home)
  return slot.kind === 'install' ? (
    <NativeChatInstallHero slot={slot} agentLabel={structuredAgentLabel(agent)} />
  ) : slot.kind === 'terminalInstall' ? (
    <NativeChatTerminalInstallHero agent={slot.agent} install={slot.install} />
  ) : (
    <NativeChatEmptyState kind="empty" agent={agent} persona={persona} />
  )
}
