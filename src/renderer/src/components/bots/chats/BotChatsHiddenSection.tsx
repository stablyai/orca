import { ChevronRight } from 'lucide-react'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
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
  onToggleRemovedWithFocus: () => void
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
  const toggleLeftWithFocus = useRef(false)
  const onToggleRemovedWithFocus = useCallback(() => {
    toggleLeftWithFocus.current = true
  }, [])
  useLayoutEffect(() => {
    if (!toggleLeftWithFocus.current) {
      return
    }
    toggleLeftWithFocus.current = false
    if (document.activeElement === null || document.activeElement === document.body) {
      const buttons = [...(scroller.current?.querySelectorAll<HTMLElement>('button') ?? [])]
      buttons.at(-1)?.focus({ preventScroll: true })
    }
  }, [hidden.length, scroller])
  return {
    showHidden,
    toggleHidden: () => setShowHidden((open) => !open),
    onToggleRemovedWithFocus,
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
  onToggleRemovedWithFocus,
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
  onToggleRemovedWithFocus: () => void
  hidePerson: boolean
  workers: ReadonlyMap<string, { open: boolean; limit: number }>
  onFold: (chatId: string, open: boolean, limit: number) => void
  loadMore: (chatId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const toggleRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const button = toggleRef.current
    return () => {
      if (button !== null && document.activeElement === button) {
        onToggleRemovedWithFocus()
      }
    }
  }, [onToggleRemovedWithFocus])
  return (
    <div className="mt-1 flex flex-col">
      <div className="px-1">
        <Button
          ref={toggleRef}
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
