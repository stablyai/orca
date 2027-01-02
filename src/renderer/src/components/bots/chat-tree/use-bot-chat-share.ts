// Whom a chat is shared with, as its own person ticks it in "Share chat".
import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostHas } from '@/lib/bot-host-status'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import { useTeamSharingOffered } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { BOTS_CHAT_SHARE_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { Bot } from '#shared/bot-types'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { useBotPeoplePick } from '../access/BotPersonPickItems'
import {
  chatSharePick,
  sendChatSharePick,
  subscribeToChatSharePicks,
  type ChatShare
} from './chat-share-picks'

export type BotChatSharePerson = {
  accountId: string
  label: string
  name: string | null
  email?: string
}

/** Its own viewer's side chat; not a Home, a thread, a run or a room's. The host refuses the rest. */
function isViewersSideChat(bot: Bot, chat: BotChatTreeChat): boolean {
  return (
    chat.origin === 'side' &&
    !chat.homeOf &&
    !chat.run &&
    !isBotGroupMemberSession(chat.chatId) &&
    chat.person?.accountId === bot.shareViewer?.accountId
  )
}

/** Whether the host takes a change of whom a chat is shared with. */
export function useTakesChatShares(bot: Bot): boolean {
  const offered = useTeamSharingOffered()
  return useBotHostHas(bot.hostId, BOTS_CHAT_SHARE_CAPABILITY) && offered
}

/** The people it can be shared with; null where sharing isn't offered. */
export function useBotChatSharePeople(
  bot: Bot,
  chat: BotChatTreeChat
): BotChatSharePerson[] | null {
  const entries = useBotPeoplePick(bot)
  const takes = useTakesChatShares(bot)
  if (!takes || !entries || !isViewersSideChat(bot, chat)) {
    return null
  }
  // The viewer leads; the owner sees every chat anyway.
  const people = entries.slice(1).flatMap(({ pick, label, email }) =>
    pick.kind === 'person'
      ? [
          {
            accountId: pick.person.accountId,
            label,
            name: pick.person.name || null,
            ...(email ? { email } : {})
          }
        ]
      : []
  )
  return people.length > 0 ? people : null
}

const shareOf = ({ sharedWith }: BotChatTreeChat): ChatShare => ({
  everyone: sharedWith?.everyone === true,
  accountIds: sharedWith?.people.map(({ accountId }) => accountId) ?? []
})

const pickKey = (bot: Bot, chat: BotChatTreeChat): string => `${botRefKey(bot)}:${chat.chatId}`

/** Saves whom a chat is shared with; nobody stops it. */
export function useSaveChatShare(bot: Bot, chat: BotChatTreeChat): (next: ChatShare) => void {
  const t = useTranslate()
  return (next) => {
    const send = () =>
      callBotRpc(bot, 'bots.chats.share', {
        botId: bot.id,
        chatId: chat.chatId,
        everyone: next.everyone,
        accountIds: [...next.accountIds]
      })
    const readBack = async () => {
      const { chats } = await callBotRpc(bot, 'bots.chatTree', {
        botId: bot.id,
        chatId: chat.chatId
      })
      const now = chats.find(({ chatId }) => chatId === chat.chatId)
      return now ? shareOf(now) : null
    }
    sendChatSharePick(pickKey(bot, chat), next, send, readBack).catch((error: unknown) => {
      console.error('[bots] could not share a chat:', error)
      toast.error(t('bots.chatShare.failed', "Couldn't change who this chat is shared with"))
    })
  }
}

/** The ticks of one open menu, and how to change them. */
export function useBotChatShare(
  bot: Bot,
  chat: BotChatTreeChat,
  people: readonly BotChatSharePerson[]
): { share: ChatShare; toggleEveryone: () => void; toggle: (accountId: string) => void } {
  const key = pickKey(bot, chat)
  const save = useSaveChatShare(bot, chat)
  const picked = useSyncExternalStore(subscribeToChatSharePicks, () => chatSharePick(key))
  const share = picked ?? shareOf(chat)
  return {
    share,
    toggleEveryone: () => save({ everyone: !share.everyone, accountIds: [] }),
    toggle: (accountId) => {
      // Unticking one of everyone leaves the others.
      const now = share.everyone ? people.map((person) => person.accountId) : share.accountIds
      save({
        everyone: false,
        accountIds: now.includes(accountId)
          ? now.filter((id) => id !== accountId)
          : [...now, accountId]
      })
    }
  }
}
