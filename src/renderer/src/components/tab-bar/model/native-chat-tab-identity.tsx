import { BotAvatar } from '../../bots/avatars/BotAvatar'
import { ClaudeSessionAccountIcon } from '../../provider-accounts/ClaudeSessionAccountPicker'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { Bot } from '../../../../../shared/bot-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

export function nativeChatTabIdentity(bot: Bot | null, agent: string | undefined, tab: Tab) {
  if (bot) {
    return <BotAvatar bot={bot} className="size-3 rounded-[3px] text-3xs" />
  }
  const target = structuredAgentSessionTargetForHost(tab.executionHostId)
  return agent === 'claude' && target ? (
    <ClaudeSessionAccountIcon target={target} sessionId={tab.entityId} />
  ) : undefined
}
