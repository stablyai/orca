import type { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import { BOT_HOME_CHAT_TARGET } from '../../../../shared/bots/bot-mention-context'
import type { NativeChatBotChatPick } from '../native-chat/native-chat-mention-chats'
import type { BotMentionChatsRead } from './bot-mention-chats-read'

type Translate = ReturnType<typeof useTranslate>

/** A picked chat by the bot's latest read: checking until read, and never fine when in doubt.
 *  Callers must check `bots.default-chat-routing.v1` before passing the `home` sentinel. */
export function chatPick(
  read: BotMentionChatsRead | null,
  bot: Bot,
  chatId: string,
  unreachable: string,
  t: Translate,
  retry: () => void
): NativeChatBotChatPick {
  if (read === null || read.status === 'loading') {
    return { state: 'checking' }
  }
  if (read.status === 'error') {
    return { state: 'unavailable', why: unreachable, retry }
  }
  if (chatId === BOT_HOME_CHAT_TARGET) {
    if (
      read.rows.some(
        (entry) =>
          entry.home && (entry.homeOf === undefined || entry.homeOf === 'owner') && entry.self
      )
    ) {
      return {
        state: 'unavailable',
        why: t(
          'bots.chat.mentionChatSelf',
          '{{name}}\'s chat "{{chat}}" is this chat, so it can\'t take messages from it.',
          { name: bot.name, chat: t('bots.chats.home', 'Home Chat') }
        )
      }
    }
    return { state: 'ok' }
  }
  const row = read.rows.find((entry) => entry.id === chatId)
  if (!row) {
    return {
      state: 'unavailable',
      why: t('bots.chat.mentionChatNotItsChat', "That chat isn't one of {{name}}'s.", {
        name: bot.name
      })
    }
  }
  const chat = row.home
    ? t('bots.chats.home', 'Home Chat')
    : row.title || t('bots.chats.untitled', 'New chat')
  const values = { name: bot.name, chat }
  if (row.self) {
    return {
      state: 'unavailable',
      why: t(
        'bots.chat.mentionChatSelf',
        '{{name}}\'s chat "{{chat}}" is this chat, so it can\'t take messages from it.',
        values
      )
    }
  }
  if (!row.closed) {
    return { state: 'ok' }
  }
  switch (row.reason) {
    case 'ended':
      return {
        state: 'unavailable',
        why: t(
          'bots.chat.mentionChatClosed',
          '{{name}}\'s chat "{{chat}}" was closed, so it can\'t take messages.',
          values
        )
      }
    case 'other-host':
      return {
        state: 'unavailable',
        why: t(
          'bots.chat.mentionChatElsewhere',
          '{{name}}\'s chat "{{chat}}" now runs on another computer, so it can\'t take messages from this chat.',
          values
        )
      }
    case 'unverifiable':
    case undefined:
      return {
        state: 'unavailable',
        why: t(
          'bots.chat.mentionChatUnverifiable',
          "Orca can't confirm this chat can take messages."
        )
      }
  }
}
