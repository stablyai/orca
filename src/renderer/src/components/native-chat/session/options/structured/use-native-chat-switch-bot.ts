import { useMemo } from 'react'
import { useBotForChat } from '@/components/bots/bot-workspace'
import type { BotRef } from '@/lib/bot-hosts'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** The bot an idle chat's agent switch goes through: the chat's owner, or for a side chat in a bot's
 *  home (which no owner link names), that home's bot on the chat's own host. */
export function useNativeChatSwitchBot(
  chatBot: BotRef | null,
  ownerWorktreeId: string | null | undefined,
  target: RuntimeClientTarget
): BotRef | null {
  const homeBot = useBotForChat(ownerWorktreeId ? { worktreeId: ownerWorktreeId, target } : null)
  const bot = chatBot ?? homeBot
  const id = bot?.id
  const hostId = bot?.hostId
  return useMemo(
    () => (id !== undefined && hostId !== undefined ? { id, hostId } : null),
    [id, hostId]
  )
}
