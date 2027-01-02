// "“…” is no longer shared with you." by the message box of the Home Chat, until closed or the next message.
import { useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { isSameBot } from '@/lib/bot-hosts'
import { useBotForChat, type BotChatHome } from '@/lib/bots/workspaces/bot-workspace'
import type { NativeChatComposerNotice } from '@/components/native-chat/composer/controls/native-chat-composer-notice'
import {
  dismissEndedChatShare,
  readEndedChatShares,
  subscribeToEndedChatShares
} from './ended-chat-shares'

/** `notices`, and after them a line for each chat taken back from this account, in its bot's Home Chat. */
export function useWithEndedChatShares(
  notices: NativeChatComposerNotice[],
  home: BotChatHome | null,
  sessionId: string
): NativeChatComposerNotice[] {
  const t = useTranslate()
  const ended = useSyncExternalStore(subscribeToEndedChatShares, readEndedChatShares)
  const bot = useBotForChat(ended.length > 0 ? home : null)
  const here =
    bot?.chatSessionId === sessionId ? ended.filter((share) => isSameBot(share.bot, bot)) : []
  return here.length === 0
    ? notices
    : [
        ...notices,
        ...here.map((share) => ({
          key: `chat-share:${share.sessionId}`,
          kind: 'chat-share' as const,
          text: t('bots.chatShare.ended', '“{{title}}” is no longer shared with you.', {
            title: share.title
          }),
          onDismiss: () => dismissEndedChatShare(share)
        }))
      ]
}
