// Whom a chat is shared with, as its own person ticks it in "Share chat".
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostHas } from '@/lib/bot-host-status'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import { BOTS_CHAT_SHARE_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { Bot } from '#shared/bot-types'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { isBotChatSharingReleased } from '#shared/bots/sharing/bot-chat-sharing-release'
import { useBotPeoplePick } from '../access/BotPersonPickItems'

type ChatShare = { everyone: boolean; accountIds: readonly string[] }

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

/** The people it can be shared with; null where sharing isn't offered. */
export function useBotChatSharePeople(
  bot: Bot,
  chat: BotChatTreeChat
): BotChatSharePerson[] | null {
  const entries = useBotPeoplePick(bot)
  const takes = useBotHostHas(bot.hostId, BOTS_CHAT_SHARE_CAPABILITY)
  if (!isBotChatSharingReleased() || !takes || !entries || !isViewersSideChat(bot, chat)) {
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

// A choice the list may not show yet: its next read can take a second, and ticking again meanwhile
// must start from this, or the host would be sent a list without it.
const SENT_KEPT_MS = 5_000
const sent = new Map<string, ChatShare>()

/** The ticks of one open menu, and how to change them. */
export function useBotChatShare(
  bot: Bot,
  chat: BotChatTreeChat,
  people: readonly BotChatSharePerson[]
): { share: ChatShare; toggleEveryone: () => void; toggle: (accountId: string) => void } {
  const t = useTranslate()
  const key = `${botRefKey(bot)}:${chat.chatId}`
  const [picked, setPicked] = useState<ChatShare | null>(() => sent.get(key) ?? null)
  const sending = useRef<Promise<void>>(Promise.resolve())
  const share = picked ?? {
    everyone: chat.sharedWith?.everyone === true,
    accountIds: chat.sharedWith?.people.map(({ accountId }) => accountId) ?? []
  }
  const save = (next: ChatShare): void => {
    setPicked(next)
    sent.set(key, next)
    const forget = (): void => {
      if (sent.get(key) === next) {
        sent.delete(key)
      }
    }
    // One after the other, so the last tick is the one that counts.
    sending.current = sending.current.then(async () => {
      try {
        await callBotRpc(bot, 'bots.chats.share', {
          botId: bot.id,
          chatId: chat.chatId,
          everyone: next.everyone,
          accountIds: [...next.accountIds]
        })
        setTimeout(forget, SENT_KEPT_MS)
      } catch (error) {
        console.error('[bots] could not share a chat:', error)
        forget()
        setPicked((current) => (current === next ? null : current))
        toast.error(t('bots.chatShare.failed', "Couldn't change who this chat is shared with"))
      }
    })
  }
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
