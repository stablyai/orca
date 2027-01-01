// The people sign on a shared chat, in the Chats tab, the sidebar and its tab; its tooltip says who.
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useBotForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import type { Bot } from '#shared/bot-types'
import { isBotChatSharingReleased } from '#shared/bots/sharing/bot-chat-sharing-release'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import { BotShareMark } from '../sharing/BotShareMark'
import { useBotChatOfSession } from './use-bot-chat-tree'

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
  const isSharedWithViewer =
    viewer !== undefined &&
    viewer.accountId !== person?.accountId &&
    (sharedWith.everyone || sharedWith.people.some((one) => one.accountId === viewer.accountId))
  if (isSharedWithViewer) {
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

export function BotChatShareMark({
  bot,
  chat
}: {
  bot: Bot
  chat: BotChatTreeChat
}): React.JSX.Element | null {
  const t = useTranslate()
  const line = isBotChatSharingReleased() ? chatShareLine(bot, chat, t) : null
  return line ? (
    // Above the row's own full-size button, so its tooltip opens.
    <span className="relative flex shrink-0">
      <BotShareMark line={line} />
    </span>
  ) : null
}

/** The same on the chat's tab. */
export function BotChatTabShareMark({
  workspaceId,
  sessionId
}: {
  workspaceId: string
  sessionId: string
}): React.JSX.Element | null {
  const bot = useBotForWorkspace(isBotChatSharingReleased() ? workspaceId : null)
  const chat = useBotChatOfSession(bot, sessionId)
  return bot && chat?.sharedWith ? (
    <span className="mr-1.5 flex shrink-0">
      <BotChatShareMark bot={bot} chat={chat} />
    </span>
  ) : null
}
