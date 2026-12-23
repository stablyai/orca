import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  chatFoldCounts,
  chatFoldSummary,
  type BotChatTreeChat
} from '../../../src/shared/bots/bot-chat-tree'
import { botChatPlace } from '../../../src/shared/bots/bot-chat-tree-view'
import type { TreeBot } from './MobileBotWorkerRow'

/** A chat row's second line: its state, else where it is and the last thing said. */
export function useMobileBotChatLine(bot: TreeBot, chat: BotChatTreeChat, folded: boolean): string {
  const t = useMobileTranslation()
  if (chat.live === 'replying') {
    return t('bots.chats.replying', 'Replying…')
  }
  const place = botChatPlace(chat)
  if (chat.live === 'needs-you') {
    const waiting = t('bots.chats.waiting', 'Waiting for you')
    return place ? `${place} · ${waiting}` : waiting
  }
  const counts = folded ? chatFoldCounts(chat) : null
  if (counts) {
    return chatFoldSummary(t, counts)
  }
  const preview =
    // Its computer already sends this as plain text.
    chat.preview ??
    (chat.origin === 'home'
      ? t('bots.chats.sayHi', 'Say hi to {{name}}', { name: bot.name })
      : t('bots.chats.noMessages', 'No messages yet'))
  return [
    place,
    chat.homeOf ? null : chat.person?.name,
    chat.closed ? t('bots.chats.closedShort', 'closed') : null,
    preview
  ]
    .filter(Boolean)
    .join(' · ')
}
