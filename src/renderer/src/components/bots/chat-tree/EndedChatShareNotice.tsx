// "Lea stopped sharing …" above the message box of the Home Chat, until closed or the next message.
import { useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isSameBot } from '@/lib/bot-hosts'
import { useBotForChat, type BotChatHome } from '@/lib/bots/workspaces/bot-workspace'
import { NativeChatComposerNotices } from '@/components/native-chat/composer/controls/NativeChatComposerNotices'
import { isBotChatSharingReleased } from '#shared/bots/sharing/bot-chat-sharing-release'
import {
  dismissEndedChatShare,
  readEndedChatShares,
  subscribeToEndedChatShares
} from './ended-chat-shares'

type HomeChat = { home: BotChatHome | null; sessionId: string; focusComposer: () => void }

export function EndedChatShareNotice(chat: HomeChat): React.JSX.Element | null {
  return isBotChatSharingReleased() ? <ReleasedNotice {...chat} /> : null
}

function ReleasedNotice({ home, sessionId, focusComposer }: HomeChat): React.JSX.Element | null {
  const t = useTranslate()
  const bot = useBotForChat(home)
  const ended = useSyncExternalStore(subscribeToEndedChatShares, readEndedChatShares)
  if (bot?.chatSessionId !== sessionId) {
    return null
  }
  const notices = ended.flatMap((share) =>
    isSameBot(share.bot, bot)
      ? [
          {
            key: `chat-share:${share.chatId}`,
            kind: 'chat-share' as const,
            text: t('bots.chatShare.ended', '{{name}} stopped sharing “{{title}}”.', {
              name: share.sharer,
              title: share.title
            }),
            onDismiss: () => {
              dismissEndedChatShare(share)
              focusComposer()
            }
          }
        ]
      : []
  )
  return (
    <div className={cn(notices.length > 0 && 'px-3 pt-2 sm:px-4')}>
      <NativeChatComposerNotices
        notices={notices}
        className="mx-auto w-full max-w-(--chat-content-max-width)"
      />
    </div>
  )
}
