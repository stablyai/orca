import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '#shared/bot-types'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import { BotChatTreeGroup } from '../chat-tree/BotChatTreeGroup'
import { useHiddenRowFocusRecovery } from '../sidebar/BotSidebarHiddenChats'

export function useBotPanelHiddenShelf(
  scroller: React.RefObject<HTMLDivElement | null>,
  hidden: readonly BotChatTreeChat[]
): {
  showHidden: boolean
  toggleHidden: () => void
  onVisibleRowFocus: (chatId: string) => void
  onVisibleRowBlur: () => void
} {
  const [showHidden, setShowHidden] = useState(false)
  const hiddenIds = hidden.map((chat) => chat.chatId)
  const { onVisibleRowFocus, onVisibleRowBlur } = useHiddenRowFocusRecovery({
    containerRef: scroller,
    hiddenChatIds: hiddenIds,
    showHidden,
    toggleSelector: '[data-bot-panel-hidden-toggle]',
    fallbackRowSelector: 'button'
  })
  return {
    showHidden,
    toggleHidden: () => setShowHidden((open) => !open),
    onVisibleRowFocus,
    onVisibleRowBlur
  }
}

export function BotChatsHiddenSection({
  bot,
  workspaceId,
  chats,
  open,
  onToggle,
  hidePerson,
  workers,
  onFold,
  loadMore
}: {
  bot: Bot
  workspaceId?: string
  chats: readonly BotChatTreeChat[]
  open: boolean
  onToggle: () => void
  hidePerson: boolean
  workers: ReadonlyMap<string, { open: boolean; limit: number }>
  onFold: (chatId: string, open: boolean, limit: number) => void
  loadMore: (chatId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mt-1 flex flex-col">
      <div className="px-1">
        <Button
          type="button"
          size="xs-tight"
          variant="ghost-muted-inset"
          data-bot-panel-hidden-toggle=""
          aria-expanded={open}
          className="h-auto min-h-6 justify-start text-left whitespace-normal"
          onClick={onToggle}
        >
          <ChevronRight className={cn('mr-0.5 size-3', open && 'rotate-90')} />
          {t('bots.chats.hiddenCount', 'Hidden ({{count}})', { count: chats.length })}
        </Button>
      </div>
      {open
        ? chats.map((chat) => (
            <BotChatTreeGroup
              key={chat.chatId}
              bot={bot}
              workspaceId={workspaceId}
              chat={chat}
              hidePerson={hidePerson}
              unfolded={workers.get(chat.chatId)?.open ?? false}
              limit={workers.get(chat.chatId)?.limit}
              onFold={(nextOpen, nextLimit) => onFold(chat.chatId, nextOpen, nextLimit)}
              loadMore={loadMore}
            />
          ))
        : null}
    </div>
  )
}
