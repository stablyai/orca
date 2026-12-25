// A bot chat's mark, persisted in this device's UI state: marked chats sort first and draw a flag.
import { useCallback } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import { botChatMarkKey } from '../../../../shared/bots/bot-chat-tree'

type BotRef = Pick<Bot, 'hostId' | 'id'>

/** Whether one chat of a bot is marked. */
export function useBotChatMark(bot: BotRef, chatId: string): boolean {
  const key = botChatMarkKey(bot.hostId, bot.id, chatId)
  return useAppStoreFields(['botChatMarks'], (s) => s.botChatMarks[key] === true)
}

/** Whether a chat of a bot is marked, as a stable lookup for sorting that changes with the marks. */
export function useBotChatMarkLookup(
  bot: (Pick<Bot, 'hostId'> & Partial<Pick<Bot, 'id'>>) | null
): (chatId: string) => boolean {
  const marks = useAppStoreFields(['botChatMarks'], (s) => s.botChatMarks)
  const hostId = bot?.hostId
  const botId = bot?.id
  return useCallback(
    (chatId: string) =>
      hostId !== undefined &&
      botId !== undefined &&
      marks[botChatMarkKey(hostId, botId, chatId)] === true,
    [marks, hostId, botId]
  )
}

/** Marks or clears one chat; persisted with the UI state. */
export function setBotChatMark(bot: BotRef, chatId: string, marked: boolean): void {
  appStoreActions.setBotChatMark(bot.hostId, bot.id, chatId, marked)
}
