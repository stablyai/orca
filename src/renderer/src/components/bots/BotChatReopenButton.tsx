import { RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { reopenBotChat } from './bot-chat-reopen'

type ReopenableChat = Pick<BotChatTreeChat, 'closed' | 'autoClosedAt'>

/** Orca closed it, so it reopens in place rather than reading in Session History. */
export const botChatClosedByOrca = (chat: ReopenableChat): boolean =>
  chat.closed && Boolean(chat.autoClosedAt)

/** A chat Orca closed: the row's own Reopen, kept clear of the row's truncating text. */
export function BotChatReopenButton({
  bot,
  chat,
  className
}: {
  bot: Bot
  chat: ReopenableChat & Pick<BotChatTreeChat, 'chatId'>
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!botChatClosedByOrca(chat)) {
    return null
  }
  const label = t('bots.chats.autoClose.reopen', 'Reopen')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost-on-accent"
          size="icon-xs"
          // Positioned, so it sits over a row's own full-size button.
          className={cn('relative shrink-0', className)}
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
