import { RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { reopenBotChat } from './bot-chat-reopen'

type ReopenableChat = Pick<BotChatTreeChat, 'chatId' | 'closed' | 'autoClosedAt'>

const closedByOrca = (chat: ReopenableChat): boolean => chat.closed && Boolean(chat.autoClosedAt)

/** A chat Orca closed: its row's right-click menu reopens it in place. Any other row is left as is. */
export function BotChatReopenMenu({
  bot,
  chat,
  children
}: {
  bot: Bot
  chat: ReopenableChat
  children: React.ReactElement
}): React.JSX.Element {
  const t = useTranslate()
  if (!closedByOrca(chat)) {
    return children
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => reopenBotChat(bot, chat.chatId)}>
          {t('bots.chats.autoClose.reopen', 'Reopen')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** A chat Orca closed: the row's own Reopen, kept clear of the row's truncating text. */
export function BotChatReopenButton({
  bot,
  chat
}: {
  bot: Bot
  chat: ReopenableChat
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!closedByOrca(chat)) {
    return null
  }
  const label = t('bots.chats.autoClose.reopen', 'Reopen')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          // Positioned, so it sits over a row's own full-size button.
          className="relative shrink-0"
          aria-label={label}
          onClick={(event) => {
            event.stopPropagation()
            reopenBotChat(bot, chat.chatId)
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <RotateCcw />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
