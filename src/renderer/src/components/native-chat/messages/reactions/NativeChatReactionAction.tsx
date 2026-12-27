import { useRef, useState } from 'react'
import { Plus, SmilePlus } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { EmojiPicker } from '@/components/ui/emoji-picker'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  QUICK_REACTION_EMOJIS,
  reactionEmojiKey,
  toggleNativeChatMessageReaction,
  useNativeChatMessageReactions,
  useNativeChatReactionScope
} from './native-chat-reactions-store'

/** React action in a message row's action bar or beside existing reaction pills. */
export function NativeChatReactionAction({
  messageId,
  align = 'start',
  variant = 'icon',
  onOpenChange,
  className
}: {
  messageId: string
  align?: 'start' | 'end'
  variant?: 'icon' | 'pill'
  onOpenChange?: (open: boolean) => void
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const scopeKey = useNativeChatReactionScope()
  const reactions = useNativeChatMessageReactions(messageId)
  const [open, setOpen] = useState(false)
  const [showPicker, setShowPicker] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const activeKeys = new Set(reactions.map(reactionEmojiKey))
  const addLabel = t('components.native-chat.reactions.add', 'Add reaction')
  const moreLabel = t('components.native-chat.reactions.more', 'More emojis')
  const searchPlaceholder = t(
    'components.native-chat.reactions.searchPlaceholder',
    'Search emojis…'
  )

  const handleOpenChange = (nextOpen: boolean): void => {
    setOpen(nextOpen)
    if (!nextOpen) {
      setShowPicker(false)
    }
    onOpenChange?.(nextOpen)
  }

  const handleSelect = (emoji: string): void => {
    // Removing the last reaction unmounts the reaction bar and this trigger with it, so focus
    // moves to the row's remaining reaction action, as removing the last pill does.
    const removesLast = reactions.length === 1 && activeKeys.has(reactionEmojiKey(emoji))
    const row = removesLast ? triggerRef.current?.closest('.group') : null
    toggleNativeChatMessageReaction(scopeKey, messageId, emoji)
    handleOpenChange(false)
    if (row) {
      queueMicrotask(() => {
        row.querySelector<HTMLButtonElement>('[data-native-chat-reaction-action]')?.focus()
      })
    }
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          data-native-chat-reaction-action=""
          aria-label={addLabel}
          title={addLabel}
          className={cn(
            variant === 'pill'
              ? 'inline-flex h-6 w-7 shrink-0 items-center justify-center rounded-full border border-transparent text-chat-foreground-faint transition-colors hover:border-border/80 hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
              : 'flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            // A subagent's read-only view has no reactions of its own.
            '[[data-native-chat-subagent-view]_&]:hidden',
            className
          )}
        >
          <SmilePlus className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align={align}
        sideOffset={6}
        tone="menu"
        wheelScroll
        data-native-chat-find-skip
        className="w-auto"
      >
        <div className="p-1.5">
          <div role="group" aria-label={addLabel} className="flex items-center gap-0.5">
            {QUICK_REACTION_EMOJIS.map((emoji) => {
              const active = activeKeys.has(reactionEmojiKey(emoji))
              const label = active
                ? t('components.native-chat.reactions.remove', 'Remove {{emoji}} reaction', {
                    emoji
                  })
                : t('components.native-chat.reactions.toggle', 'React with {{emoji}}', { emoji })
              return (
                <button
                  key={emoji}
                  type="button"
                  aria-label={label}
                  title={label}
                  aria-pressed={active}
                  onClick={() => handleSelect(emoji)}
                  className={cn(
                    'flex size-7 items-center justify-center rounded-md text-base leading-none transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active && 'bg-accent ring-1 ring-border'
                  )}
                >
                  <span aria-hidden>{emoji}</span>
                </button>
              )
            })}
            <button
              type="button"
              aria-label={moreLabel}
              title={moreLabel}
              aria-expanded={showPicker}
              onClick={() => setShowPicker((prev) => !prev)}
              className={cn(
                'ml-0.5 flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                showPicker && 'bg-accent text-accent-foreground'
              )}
            >
              <Plus className="size-3.5" />
            </button>
          </div>
          {showPicker ? (
            <div className="mt-1.5 border-t border-border/60 pt-1.5">
              <EmojiPicker
                onSelect={handleSelect}
                searchPlaceholder={searchPlaceholder}
                height={220}
                width={264}
                compact
                surface="transparent"
                autoFocusSearch
              />
            </div>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}
