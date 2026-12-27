// The strip over a reply about no item: whose mail it answers, each opening the chat it came from.
import { ArrowUpRight, MessageSquare } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { openAgentMessageSender } from '@/lib/agent-session/open/open-agent-message-sender'
import { useStructuredChatNaming } from '@/runtime/native-chat/naming/structured-conversation-name'
import type { NativeChatBotTurnSource } from '#shared/native-chat/transcript/bot-chat/native-chat-bot-turn-items'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import {
  unnamedSenderLabel,
  useAgentMessageSenderBot,
  useAgentMessageSenderName
} from '@/lib/agent-session/senders/native-chat-agent-message-sender-label'
import { useAgentMessageSenderOpens } from '../messages/agent-senders/native-chat-agent-message-sender-view'
import { ITEM_CARD_HEADER_BUTTON_CLASS } from './NativeChatBotItemCardHeader'

/** One of the bot's own chats by its title, as every one of them is named after the bot; anyone else
 *  by name. `open` is null when nothing can open it. */
function useShownSource({ from, sender }: NativeChatBotTurnSource): {
  isOwnChat: boolean
  name: string
  open: (() => void) | null
} {
  const t = useTranslate()
  const owner = useNativeChatVisualOwner()
  const worktreeId = owner?.worktreeId ?? null
  const chatBot = useBotForChat(owner)
  const senderBot = useAgentMessageSenderBot(sender, worktreeId, owner?.target)
  const chatId = sender.party.orcaSessionId
  const isOwnChat =
    chatId !== null &&
    chatBot !== null &&
    senderBot?.id === chatBot.id &&
    senderBot.folderWorkspaceId === chatBot.folderWorkspaceId
  const { name: title } = useStructuredChatNaming(
    isOwnChat ? chatBot.hostId : null,
    isOwnChat ? chatId : null
  )
  const senderName = useAgentMessageSenderName(sender, worktreeId, owner?.target)
  const opens = useAgentMessageSenderOpens(sender, worktreeId, owner?.target)
  const chatTitle =
    chatId === chatBot?.chatSessionId
      ? t('bots.chats.home', 'Home Chat')
      : (title ?? t('bots.chats.untitled', 'New chat'))
  const name = isOwnChat ? chatTitle : (senderName ?? unnamedSenderLabel(t))
  return {
    isOwnChat,
    name,
    open:
      opens && worktreeId
        ? () =>
            void openAgentMessageSender(from, sender, worktreeId, owner?.target, undefined, name)
        : null
  }
}

function SourceName({ isOwnChat, name }: { isOwnChat: boolean; name: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <MessageSquare aria-hidden className="size-3.5 shrink-0 text-chat-foreground-faint" />
      <span className="flex min-w-0 items-baseline gap-1">
        <span className="shrink-0 text-xs text-chat-foreground-faint">
          {isOwnChat
            ? t('components.native-chat.itemCard.fromChat', 'From chat')
            : t('components.native-chat.itemCard.fromSender', 'From')}
        </span>
        <span className="min-w-0 truncate text-chat-foreground" title={name}>
          {name}
        </span>
      </span>
    </>
  )
}

function HeaderSource({ source }: { source: NativeChatBotTurnSource }): React.JSX.Element {
  const { isOwnChat, name, open } = useShownSource(source)
  if (!open) {
    return (
      <div className="flex min-h-8 min-w-0 flex-1 items-center gap-2 px-3 text-sm">
        <SourceName isOwnChat={isOwnChat} name={name} />
      </div>
    )
  }
  return (
    <button
      type="button"
      data-bot-reply-source-open=""
      className={cn(ITEM_CARD_HEADER_BUTTON_CLASS, 'flex-1')}
      onClick={open}
    >
      <SourceName isOwnChat={isOwnChat} name={name} />
      <ArrowUpRight
        aria-hidden
        className="ms-auto size-3.5 shrink-0 text-chat-foreground-faint group-hover/item:text-chat-foreground"
      />
    </button>
  )
}

function MenuSource({ source }: { source: NativeChatBotTurnSource }): React.JSX.Element {
  const { isOwnChat, name, open } = useShownSource(source)
  return (
    <DropdownMenuItem disabled={!open} onSelect={() => open?.()}>
      <SourceName isOwnChat={isOwnChat} name={name} />
    </DropdownMenuItem>
  )
}

/** The first keeps the strip and a menu has the rest: side by side, two titles rarely fit. */
export function NativeChatBotReplySourceHeader({
  sources
}: {
  sources: readonly NativeChatBotTurnSource[]
}): React.JSX.Element {
  const t = useTranslate()
  const [first, ...rest] = sources
  return (
    <div className="flex divide-x divide-chat-code-border overflow-hidden rounded-t-lg border-b border-chat-code-border bg-chat-code-surface">
      {first ? <HeaderSource source={first} /> : null}
      {rest.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-bot-reply-source-more=""
              className={cn(ITEM_CARD_HEADER_BUTTON_CLASS, 'shrink-0 text-chat-foreground-faint')}
            >
              {t('components.native-chat.itemCard.moreSources', '{{count}} more', {
                count: rest.length
              })}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-w-80">
            {rest.map((source) => (
              <MenuSource key={source.sender.party.address} source={source} />
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  )
}
