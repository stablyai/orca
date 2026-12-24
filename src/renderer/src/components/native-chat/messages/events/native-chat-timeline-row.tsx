// Unified one-line timeline row primitives: full-row hit area, shared hover fill, 16px left icon
// slot, and a fixed 20px right affordance slot (`>` or `↗`) aligned across folds, standalone rows,
// notices, item status lines, and Needs you rows.
import { ArrowUpRight, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/class-names'

/** Shared row surface: full-width clickable hit box with matching height and hover fill. */
export const NATIVE_CHAT_TIMELINE_ROW_CLASS =
  'group/timeline-row relative -mx-1.5 flex min-h-7 w-[calc(100%+0.75rem)] items-center gap-2 rounded-md px-1.5 font-sans text-sm leading-relaxed text-chat-foreground-faint transition-colors [[data-native-chat-bot-fold-member]_&]:min-h-6.5'

export const NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS = 'hover:bg-accent/20'

/** Fixed 16px left icon slot so 10px status dots and 14px icons share one vertical axis. */
export const NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS =
  'flex size-4 shrink-0 items-center justify-center'

/** Fixed 20px right affordance slot pinned to the row edge; always keeps its width so nothing shifts. */
export const NATIVE_CHAT_TIMELINE_RIGHT_SLOT_CLASS =
  'pointer-events-none relative ms-auto flex size-5 shrink-0 items-center justify-center text-chat-foreground-faint group-hover/timeline-row:text-chat-foreground'

/** Hover/focus-only visibility on hover-capable devices; always visible on touch devices or while open. */
export const NATIVE_CHAT_TIMELINE_RIGHT_REVEAL_CLASS =
  'transition-[opacity,transform,rotate] motion-reduce:transition-none can-hover:opacity-0 group-hover/timeline-row:opacity-100 group-focus-visible/timeline-row:opacity-100 group-has-[:focus-visible]/timeline-row:opacity-100 group-open/timeline-row:opacity-100 group-data-[state=open]/timeline-row:opacity-100'

/** For an affordance that is its button's only content: at rest it stays visible where any pointer is
 *  touch, or a touchscreen laptop shows a blank button. Stacked on can-hover to sort after it. */
export const NATIVE_CHAT_TIMELINE_ICON_ONLY_CLASS = 'can-hover:any-pointer-coarse:opacity-100'

/** Visibility class for a timeline row's trailing indicator: hidden until hover/focus when closed, visible while open or on touch. */
export function nativeChatTimelineRevealClass(open = false, revealOnHover = true): string {
  return revealOnHover && !open ? NATIVE_CHAT_TIMELINE_RIGHT_REVEAL_CLASS : ''
}

/** Combined open-rotation and hover-reveal classes for rows that render a bare <ChevronRight>. */
export function nativeChatTimelineChevronStateClass(open: boolean, revealOnHover = true): string {
  return cn(open && 'rotate-90', nativeChatTimelineRevealClass(open, revealOnHover))
}

export function NativeChatTimelineRightSlot({
  kind,
  open = false,
  revealOnHover = true,
  className
}: {
  kind: 'chevron' | 'open'
  open?: boolean
  /** False for open Needs you rows whose ↗ stays always visible. */
  revealOnHover?: boolean
  className?: string
}): React.JSX.Element {
  return (
    <span
      aria-hidden
      data-timeline-right-slot={kind}
      data-reveal-on-hover={revealOnHover ? 'true' : 'false'}
      className={cn(
        NATIVE_CHAT_TIMELINE_RIGHT_SLOT_CLASS,
        nativeChatTimelineRevealClass(open, revealOnHover),
        className
      )}
    >
      {kind === 'chevron' ? (
        <ChevronRight
          className={cn(
            'size-3.5 shrink-0 transition-transform motion-reduce:transition-none dark:opacity-75',
            open && 'rotate-90'
          )}
        />
      ) : (
        <ArrowUpRight className="size-3.5 shrink-0 dark:opacity-80" />
      )}
    </span>
  )
}
