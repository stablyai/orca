import { useRef } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  toggleNativeChatMessageReaction,
  useNativeChatMessageReactions,
  useNativeChatReactionScope
} from './native-chat-reactions-store'
import { NativeChatReactionAction } from './NativeChatReactionAction'

/** Reaction pills displayed under a message when at least one reaction is present. */
export function NativeChatReactionBar({
  messageId,
  align = 'start',
  className
}: {
  messageId: string | undefined
  align?: 'start' | 'end'
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const scopeKey = useNativeChatReactionScope()
  const reactions = useNativeChatMessageReactions(messageId)
  const barRef = useRef<HTMLDivElement>(null)

  if (!messageId || reactions.length === 0) {
    return null
  }

  const handleTogglePill = (emoji: string, index: number): void => {
    const bar = barRef.current
    const row = bar?.closest('.group')
    const remainingCount = reactions.length - 1
    toggleNativeChatMessageReaction(scopeKey, messageId, emoji)
    queueMicrotask(() => {
      if (remainingCount > 0 && bar) {
        const pills = bar.querySelectorAll<HTMLButtonElement>('[data-native-chat-reaction-pill]')
        const nextPill = pills[Math.min(index, pills.length - 1)]
        nextPill?.focus()
        return
      }
      const trigger = row?.querySelector<HTMLButtonElement>('[data-native-chat-reaction-action]')
      trigger?.focus()
    })
  }

  return (
    <div
      ref={barRef}
      data-native-chat-find-skip
      data-native-chat-reactions=""
      className={cn(
        'flex flex-wrap items-center gap-1 select-none',
        align === 'end' ? 'justify-end' : 'justify-start',
        '[[data-native-chat-subagent-view]_&]:hidden',
        className
      )}
    >
      {reactions.map((emoji, index) => {
        const label = t('components.native-chat.reactions.remove', 'Remove {{emoji}} reaction', {
          emoji
        })
        return (
          <button
            key={emoji}
            type="button"
            data-native-chat-reaction-pill=""
            aria-label={label}
            title={label}
            aria-pressed="true"
            onClick={() => handleTogglePill(emoji, index)}
            className="inline-flex h-6 items-center gap-1 rounded-full border border-border/80 bg-muted/50 px-2 text-xs leading-none text-chat-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="text-xs leading-none" aria-hidden>
              {emoji}
            </span>
            <span className="text-2xs font-medium tabular-nums text-chat-foreground-faint">1</span>
          </button>
        )
      })}
      <NativeChatReactionAction messageId={messageId} align={align} variant="pill" />
    </div>
  )
}
