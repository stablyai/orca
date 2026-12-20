// The owner's sidebar pin on a bot chat, kept on the bot's host, which then lists it without a tab and
// never closes it on its own. An open tab of the chat takes the same pin, so the tab bar agrees.
import { toast } from 'sonner'
import { callBotRpc } from '@/lib/bot-hosts'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { BOTS_CHAT_ORGANIZATION_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { botHostTakes } from './bot-host-capability'
import { botErrorMessage } from './bot-presentation'
import { tabOfBotHost } from './use-bot-sidebar-older-chats'

/** Pin or Unpin shows on the owner's own agents, on a host that keeps pins, for a side chat with
 *  something in it that is still open; Home, terminal runs and shared agents never show it. */
export function botChatOffersPin(
  bot: Pick<Bot, 'id' | 'hostId'>,
  chat: Pick<BotChatTreeChat, 'origin' | 'homeOf' | 'run' | 'closed' | 'empty' | 'pinned'>
): boolean {
  return (
    !chat.run &&
    chat.origin !== 'home' &&
    chat.homeOf === undefined &&
    (chat.pinned === true || (!chat.closed && chat.empty !== true)) &&
    !isSharedBotHost(bot.hostId) &&
    botHostTakes(bot, BOTS_CHAT_ORGANIZATION_RUNTIME_CAPABILITY)
  )
}

/** The chat's open tabs in the bot's home take the pin too; the tab pin keeps Home first. */
function alignOpenChatTabs(
  bot: Pick<Bot, 'hostId' | 'folderWorkspaceId'>,
  chat: Pick<BotChatTreeChat, 'chatId' | 'liveSessionId'>,
  pinned: boolean
): void {
  const ids = new Set([chat.chatId, ...(chat.liveSessionId ? [chat.liveSessionId] : [])])
  const tabs =
    useAppStore.getState().unifiedTabsByWorktree[folderWorkspaceKey(bot.folderWorkspaceId)] ?? []
  for (const tab of tabs) {
    if (
      tabOfBotHost(tab, bot.hostId) &&
      ids.has(tab.entityId) &&
      Boolean(tab.isPinned) !== pinned
    ) {
      if (pinned) {
        appStoreActions.pinTab(tab.id)
      } else {
        appStoreActions.unpinTab(tab.id)
      }
    }
  }
}

export async function setBotChatPinned(
  bot: Bot,
  chat: Pick<BotChatTreeChat, 'chatId' | 'liveSessionId'>,
  pinned: boolean
): Promise<void> {
  try {
    await callBotRpc(bot, 'bots.chats.organize', {
      op: 'pin',
      botId: bot.id,
      chatId: chat.chatId,
      pinned
    })
  } catch (error) {
    toast.error(botErrorMessage(error))
    return
  }
  alignOpenChatTabs(bot, chat, pinned)
}
