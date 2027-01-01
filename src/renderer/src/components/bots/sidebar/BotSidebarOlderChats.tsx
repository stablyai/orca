// "Show N older" under a bot's chats in the sidebar: the settled chats a day untouched, folded. The
// toggle stays where it is when opened, with the older rows listed after it as its siblings, so "Hide
// older" never moves under the pointer; hiding them with focus on one of them moves focus to the toggle.
import type React from 'react'
import { useLayoutEffect, useRef } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { useTranslate } from '@/i18n/use-translate'
import type { BotSidebarChatView } from '#shared/bots/sidebar/bot-sidebar-tree'
import type { Worktree } from '#shared/worktree/types'

/** An older chat's row with nothing under it: no fold, no workspace lines, its time at the edge. */
export function olderRowView(chatView: BotSidebarChatView<Worktree>): BotSidebarChatView<Worktree> {
  const at = chatView.chat.lastActiveAt
  return {
    ...chatView,
    foldable: false,
    open: false,
    workers: [],
    lines: [],
    paging: null,
    trailing: at > 0 ? { kind: 'time', at } : null
  }
}

export function BotSidebarOlderToggle({
  count,
  open,
  onToggle,
  onRemovedWithFocus,
  olderFocused
}: {
  count: number
  open: boolean
  onToggle: () => void
  /** It is going away while it holds focus, so the list can hand focus on. Stable. */
  onRemovedWithFocus: () => void
  /** Focus is in one of this list's older rows or a menu one of them opened. */
  olderFocused: () => boolean
}): React.JSX.Element {
  const t = useTranslate()
  const toggleRef = useRef<HTMLButtonElement>(null)
  // Runs before its button leaves the page, while focus is still on it.
  useLayoutEffect(() => {
    const button = toggleRef.current
    return () => {
      if (button !== null && document.activeElement === button) {
        onRemovedWithFocus()
      }
    }
  }, [onRemovedWithFocus])
  const toggle = (): void => {
    if (open && olderFocused()) {
      // Focus would otherwise drop to the page as the focused row goes away.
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
      data-bot-sidebar-older-toggle=""
      aria-expanded={open}
      {...keepPaneFocusPressProps}
      className="h-auto min-h-6 justify-start text-left whitespace-normal"
      onClick={toggle}
    >
      <ChevronRight className={cn('mr-0.5 size-3', open && 'rotate-90')} />
      {open
        ? t('bots.chats.hideOlder', 'Hide older')
        : t('bots.chats.older', 'Show {{count}} older', { count })}
    </Button>
  )
}
