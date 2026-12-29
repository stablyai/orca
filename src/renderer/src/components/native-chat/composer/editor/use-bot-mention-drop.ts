import { useContext, type RefObject } from 'react'
import {
  botMentionOffersChat,
  botMentionToken,
  botMentionTokens
} from '#shared/bots/turns/bot-mention-context'
import { mentionLead } from '#shared/native-chat/input/composer/native-chat-composer-autocomplete'
import { readBotMentionChats } from '@/components/bots/chats/bot-mention-chats-read'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  NativeChatBotChatPickerContext,
  NativeChatBotChatRoomContext
} from '../../native-chat-room-context'
import type { NativeChatComposerInput } from './native-chat-composer-input'

export function useBotMentionDrop(
  inputRef: RefObject<NativeChatComposerInput | null>,
  isComposing: () => boolean,
  sessionId: string | undefined
) {
  const room = useContext(NativeChatBotChatRoomContext)
  const picker = useContext(NativeChatBotChatPickerContext)
  const resolve = useLatestHandler((caller: string, bot: BotRef, chatId?: string) => {
    const input = inputRef.current
    if (caller !== sessionId || !room || !input || input.disabled || isComposing()) {
      return
    }
    const key = botRefKey(bot)
    const member = room.mentions.find((item) => item.key === key)
    if (!member || member.unavailable || member.dimmed) {
      return
    }
    const token = room.token?.(key)
    const [target] = token ? botMentionTokens(token) : []
    if (!target || target.id !== bot.id) {
      return
    }
    const local = !target.server && !target.client
    if (chatId === undefined) {
      return local && picker?.selfId === bot.id ? undefined : token
    }
    // A specific chat is local to the composer's host, even when two hosts use the same bot id.
    if (!local || !picker?.offers(bot.id) || !chatId || chatId === sessionId) {
      return
    }
    const chat = botMentionToken(target, chatId)
    return botMentionTokens(chat)[0]?.chatId === chatId ? chat : undefined
  })

  return useLatestHandler(async (bot: BotRef, chatId?: string) => {
    const input = inputRef.current
    if (!input?.insertMention || !sessionId) {
      return
    }
    const token = resolve(sessionId, bot, chatId)
    if (!token) {
      return
    }
    input.focus()
    const text = input.value
    const at = input.selectionEnd ?? text.length
    if (chatId !== undefined) {
      // Sidebar visibility alone does not grant this session permission to message the chat.
      const result = await readBotMentionChats(bot, sessionId).catch(() => null)
      if (
        !result?.chats.some((row) => row.id === chatId && botMentionOffersChat(row)) ||
        inputRef.current !== input ||
        input.value !== text ||
        input.selectionEnd !== at ||
        !input.contains?.(document.activeElement) ||
        resolve(sessionId, bot, chatId) !== token
      ) {
        return
      }
    }
    input.insertMention(at, at, token, undefined, mentionLead(text, at))
    input.scrollCaretIntoView?.()
  })
}
