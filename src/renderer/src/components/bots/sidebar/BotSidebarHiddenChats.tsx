// Collapsible "Hidden (N)" shelf under a bot's chats in the sidebar: parked idle side chats that
// stay live and auto-resurface on activity. Mirrors BotSidebarOlderToggle's layout and focus rules.
import type React from 'react'
import { useCallback, useLayoutEffect, useRef } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { BotSidebarChatView } from '#shared/bots/sidebar/bot-sidebar-tree'
import type { Worktree } from '#shared/worktree/types'

/** Tracks focus inside a collapsible sidebar shelf's rows (or portaled menus) so collapsing the
 *  shelf can move focus to its toggle instead of dropping it to document.body. */
export function useSidebarShelfFocus(
  rows: readonly BotSidebarChatView<Worktree>[],
  dataAttr: string,
  holdRef: React.RefObject<HTMLDivElement | null>
): {
  setFocused: (chatId: string | null) => void
  isFocused: () => boolean
} {
  const focusedChat = useRef<string | null>(null)
  const rowIds = useRef<ReadonlySet<string>>(new Set())
  const setFocused = useCallback((chatId: string | null) => {
    focusedChat.current = chatId
  }, [])
  useLayoutEffect(() => {
    const ids = new Set(rows.map((chatView) => chatView.chat.chatId))
    if (focusedChat.current !== null && !ids.has(focusedChat.current)) {
      focusedChat.current = null
    }
    rowIds.current = ids
  }, [rows])
  const isFocused = useCallback((): boolean => {
    const active = document.activeElement
    if (!active || active === document.body) {
      return false
    }
    const owned = [...(holdRef.current?.querySelectorAll(`[${dataAttr}]`) ?? [])].some((row) =>
      row.contains(active)
    )
    const chatId = focusedChat.current
    return owned || (chatId !== null && rowIds.current.has(chatId))
  }, [dataAttr, holdRef])
  return { setFocused, isFocused }
}

export function BotSidebarHiddenToggle({
  count,
  open,
  onToggle,
  onRemovedWithFocus,
  hiddenFocused
}: {
  count: number
  open: boolean
  onToggle: () => void
  /** The toggle is leaving while focused, so the list can move focus to the last visible chat. */
  onRemovedWithFocus: () => void
  /** Focus is in one of this list's hidden rows or a menu one of them opened. */
  hiddenFocused: () => boolean
}): React.JSX.Element {
  const t = useTranslate()
  const toggleRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const button = toggleRef.current
    return () => {
      if (button !== null && document.activeElement === button) {
        onRemovedWithFocus()
      }
    }
  }, [onRemovedWithFocus])
  const toggle = (): void => {
    if (open && hiddenFocused()) {
      toggleRef.current?.focus()
    }
    onToggle()
  }
  return (
    <Button
      size="xs-tight"
      variant="ghost-muted-inset"
      ref={toggleRef}
      type="button"
      data-bot-sidebar-hidden-toggle=""
      aria-expanded={open}
      className="h-auto min-h-6 justify-start text-left whitespace-normal"
      onClick={toggle}
    >
      <ChevronRight className={cn('mr-0.5 size-3', open && 'rotate-90')} />
      {t('bots.chats.hiddenCount', 'Hidden ({{count}})', { count })}
    </Button>
  )
}
