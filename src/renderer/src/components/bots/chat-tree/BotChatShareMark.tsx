// The people sign on a shared chat, in the Chats tab, the sidebar and its tab; its tooltip says who.
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import { isBotChatSharingReleased } from '#shared/bots/sharing/bot-chat-sharing-release'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import { BotShareMark } from '../sharing/BotShareMark'
import { isSharedWithViewer, useSharedChatOpened } from './opened-shared-chats'
import { useBotChatOfTab, type ChatTabOfSession } from './use-bot-chat-of-tab'

/** "Shared by Lea" to whom it is shared with, "Shared with Ben, Kai" to everyone else who sees it. */
function chatShareLine(
  bot: Pick<Bot, 'name' | 'shareViewer'>,
  { person, sharedWith }: Pick<BotChatTreeChat, 'person' | 'sharedWith'>,
  t: Translate
): string | null {
  if (!sharedWith) {
    return null
  }
  const viewer = bot.shareViewer
  if (viewer && isSharedWithViewer(bot, { person, sharedWith })) {
    return t('bots.share.sharedBy', 'Shared by {{name}}', {
      name: person?.name ?? viewer.ownerName ?? t('bots.items.filter.owner', 'Owner')
    })
  }
  return sharedWith.everyone
    ? t('bots.chatShare.sharedWithEveryone', 'Shared with everyone who has {{name}}', {
        name: bot.name
      })
    : t('bots.share.sharedWith', 'Shared with {{names}}', {
        names: sharedWith.people.map(({ name }) => name).join(', ')
      })
}

type ChatShareMarkProps = { bot: Bot; chat: BotChatTreeChat }

export function BotChatShareMark({ bot, chat }: ChatShareMarkProps): React.JSX.Element | null {
  return isBotChatSharingReleased() && chat.sharedWith ? (
    <ReleasedShareMark bot={bot} chat={chat} />
  ) : null
}

function ReleasedShareMark({ bot, chat }: ChatShareMarkProps): React.JSX.Element | null {
  const line = chatShareLine(bot, chat, useTranslate())
  return line ? (
    // Above the row's own full-size button, so its tooltip opens.
    <span className="relative flex shrink-0">
      <BotShareMark line={line} />
    </span>
  ) : null
}

/** The same on the chat's tab. */
export function BotChatTabShareMark(tab: ChatTabOfSession): React.JSX.Element | null {
  return isBotChatSharingReleased() ? <ReleasedTabShareMark {...tab} /> : null
}

function ReleasedTabShareMark(tab: ChatTabOfSession): React.JSX.Element | null {
  const { bot, chat } = useBotChatOfTab(tab)
  useSharedChatOpened(bot && chat && isSharedWithViewer(bot, chat) ? chat.chatId : null)
  return bot && chat?.sharedWith ? (
    <span className="mr-1.5 flex shrink-0">
      <BotChatShareMark bot={bot} chat={chat} />
    </span>
  ) : null
}
