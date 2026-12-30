// Collapsible "Hidden (N)" shelf under a bot's chats in the sidebar: parked idle side chats that
// stay live and auto-resurface on activity. Mirrors BotSidebarOlderToggle's layout and focus rules.
import type React from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { splitHiddenBotSidebarChats } from '#shared/bots/chats/bot-hidden-chats'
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

/** Moves keyboard focus onto the collapsed Hidden toggle (or a surviving row) when hiding a chat
 *  unmounts the row that held focus. */
export function useHiddenRowFocusRecovery({
  containerRef,
  hiddenChatIds,
  showHidden,
  toggleSelector,
  fallbackRowSelector
}: {
  containerRef: React.RefObject<HTMLElement | null>
  hiddenChatIds: readonly string[]
  showHidden: boolean
  toggleSelector: string
  fallbackRowSelector: string
}): {
  onVisibleRowFocus: (chatId: string) => void
  onVisibleRowBlur: () => void
} {
  const focusedVisibleChat = useRef<string | null>(null)
  const onVisibleRowFocus = useCallback((chatId: string) => {
    focusedVisibleChat.current = chatId
  }, [])
  const onVisibleRowBlur = useCallback(() => {
    if (document.activeElement && document.activeElement !== document.body) {
      focusedVisibleChat.current = null
    }
  }, [])
  useLayoutEffect(() => {
    const chatId = focusedVisibleChat.current
    if (!chatId || showHidden || !hiddenChatIds.includes(chatId)) {
      return
    }
    focusedVisibleChat.current = null
    if (document.activeElement === null || document.activeElement === document.body) {
      const container = containerRef.current
      const toggle = container?.querySelector<HTMLElement>(toggleSelector)
      if (toggle) {
        toggle.focus({ preventScroll: true })
        return
      }
      const rows = [...(container?.querySelectorAll<HTMLElement>(fallbackRowSelector) ?? [])]
      rows.at(-1)?.focus({ preventScroll: true })
    }
  }, [containerRef, hiddenChatIds, showHidden, toggleSelector, fallbackRowSelector])
  return { onVisibleRowFocus, onVisibleRowBlur }
}

/** Moves focus back to the last surviving sidebar chat row when an older/hidden shelf toggle
 *  unmounts while focused. */
export function useToggleRemovedFocusRecovery(
  holdRef: React.RefObject<HTMLDivElement | null>,
  olderCount: number,
  hiddenCount: number
): () => void {
  const toggleLeftWithFocus = useRef(false)
  const markToggleLeftWithFocus = useCallback(() => {
    toggleLeftWithFocus.current = true
  }, [])
  useLayoutEffect(() => {
    if (!toggleLeftWithFocus.current) {
      return
    }
    toggleLeftWithFocus.current = false
    if (document.activeElement === null || document.activeElement === document.body) {
      const rows = [
        ...(holdRef.current?.querySelectorAll<HTMLElement>('[data-bot-sidebar-chat]') ?? [])
      ]
      rows.at(-1)?.focus()
    }
  }, [olderCount, hiddenCount, holdRef])
  return markToggleLeftWithFocus
}

/** Splits hidden sidebar chats, opens the Hidden shelf on reveal, and preserves keyboard focus
 *  across shelf collapse or hiding a focused visible row. */
export function useBotSidebarHiddenShelf({
  chats,
  revealNonce,
  revealChatId,
  showHidden,
  onOpenHidden,
  holdRef
}: {
  chats: readonly BotSidebarChatView<Worktree>[]
  revealNonce: number | null
  revealChatId: string | undefined
  showHidden: boolean
  onOpenHidden: () => void
  holdRef: React.RefObject<HTMLDivElement | null>
}): {
  visibleViews: BotSidebarChatView<Worktree>[]
  hidden: BotSidebarChatView<Worktree>[]
  setHiddenFocused: (chatId: string | null) => void
  hiddenFocused: () => boolean
  setVisibleFocused: (chatId: string | null) => void
} {
  const { visible: visibleViews, hidden } = useMemo(
    () => splitHiddenBotSidebarChats(chats),
    [chats]
  )
  const hiddenIds = useMemo(() => hidden.map((entry) => entry.chat.chatId), [hidden])
  useEffect(() => {
    if (revealNonce !== null && revealChatId && !showHidden && hiddenIds.includes(revealChatId)) {
      onOpenHidden()
    }
  }, [revealNonce, revealChatId, showHidden, hiddenIds, onOpenHidden])
  const { onVisibleRowFocus, onVisibleRowBlur } = useHiddenRowFocusRecovery({
    containerRef: holdRef,
    hiddenChatIds: hiddenIds,
    showHidden,
    toggleSelector: '[data-bot-sidebar-hidden-toggle]',
    fallbackRowSelector: '[data-bot-sidebar-chat]'
  })
  const setVisibleFocused = useCallback(
    (chatId: string | null) => {
      if (chatId) {
        onVisibleRowFocus(chatId)
      } else {
        onVisibleRowBlur()
      }
    },
    [onVisibleRowBlur, onVisibleRowFocus]
  )
  const { setFocused: setHiddenFocused, isFocused: hiddenFocused } = useSidebarShelfFocus(
    hidden,
    'data-bot-sidebar-hidden-chat',
    holdRef
  )
  return {
    visibleViews,
    hidden,
    setHiddenFocused,
    hiddenFocused,
    setVisibleFocused
  }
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
