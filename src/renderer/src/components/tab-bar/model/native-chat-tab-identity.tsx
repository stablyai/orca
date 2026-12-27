import { BotAvatar } from '../../bots/avatars/BotAvatar'
import { ClaudeSessionAccountIcon } from '../../provider-accounts/ClaudeSessionAccountPicker'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../shared/bot-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

export function nativeChatTabIdentity(bot: Bot | null, agent: string | undefined, tab: Tab) {
  if (bot) {
    return <BotAvatar bot={bot} className="size-3 rounded-[3px] text-3xs" />
  }
  return agent === 'claude' ? <ClaudeChatIdentity tab={tab} /> : undefined
}

function ClaudeChatIdentity({ tab }: { tab: Tab }) {
  const owner = useAppStoreFields(workspaceOwnerKeys, (state) =>
    structuredAgentSessionOwnerForTab(state, tab)
  )
  const target = structuredAgentSessionTargetForHost(owner)
  return target ? <ClaudeSessionAccountIcon target={target} sessionId={tab.entityId} /> : null
}
