// The people sign on a shared chat, in the Chats tab, the sidebar and its tab; its tooltip says who.
import { useEffect } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import { isBotChatSharingReleased } from '#shared/bots/sharing/bot-chat-sharing-release'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import { BotShareMark } from '../sharing/BotShareMark'
import { noteSharedChatTab } from './ended-chat-shares'
import { useBotChatOfTab, type ChatTabOfSession } from './use-bot-chat-of-tab'

type ShareOfChat = Pick<BotChatTreeChat, 'person' | 'sharedWith'>

/** Who shares the chat with this account; null for its own chats and ones it sees anyway. */
function chatSharerName(
  { shareViewer: viewer }: Pick<Bot, 'shareViewer'>,
  { person, sharedWith }: ShareOfChat,
  t: Translate
): string | null {
  const isSharedWithViewer =
    viewer !== undefined &&
    sharedWith !== undefined &&
    viewer.accountId !== person?.accountId &&
    (sharedWith.everyone || sharedWith.people.some((one) => one.accountId === viewer.accountId))
  return isSharedWithViewer
    ? (person?.name ?? viewer.ownerName ?? t('bots.items.filter.owner', 'Owner'))
    : null
}

/** "Shared by Lea" to whom it is shared with, "Shared with Ben, Kai" to everyone else who sees it. */
function chatShareLine(
  bot: Pick<Bot, 'name' | 'shareViewer'>,
  chat: ShareOfChat,
  t: Translate
): string | null {
  const { sharedWith } = chat
  if (!sharedWith) {
    return null
  }
  const sharer = chatSharerName(bot, chat, t)
  if (sharer) {
    return t('bots.share.sharedBy', 'Shared by {{name}}', { name: sharer })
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
  const t = useTranslate()
  const isSharedWithViewer = bot && chat && chatSharerName(bot, chat, t) !== null
  const { workspaceId, hostId, sessionId } = tab
  useEffect(() => {
    // The list can lose the chat before its tab goes, so a chat it lacks stays noted.
    if (bot && chat) {
      const { chatId, title } = chat
      noteSharedChatTab(
        { workspaceId, hostId, sessionId },
        isSharedWithViewer ? { bot, chatId, title } : null
      )
    }
  }, [bot, chat, isSharedWithViewer, workspaceId, hostId, sessionId])
  return bot && chat?.sharedWith ? (
    <span className="mr-1.5 flex shrink-0">
      <BotChatShareMark bot={bot} chat={chat} />
    </span>
  ) : null
}
