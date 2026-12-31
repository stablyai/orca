import { Check, Star } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotItemQuickReply } from '#shared/bots/items/bot-item-ask'
import {
  MULTI_REPLY_ROW,
  MULTI_REPLY_SECONDARY,
  MultiReplyNumber,
  QUICK_REPLY_ROW,
  QUICK_REPLY_SLOT,
  QuickReplyKey
} from './BotItemQuickReplyKey'

export function BotItemQuickReplyOption({
  reply,
  position,
  multi,
  pressed,
  disabled,
  buttonRef,
  onActivate
}: {
  reply: BotItemQuickReply
  /** Its place in the list from 1, which is also its key. */
  position: number
  multi: boolean
  /** Checked or picked before; undefined when the question holds no pick to show. */
  pressed: boolean | undefined
  disabled: boolean
  buttonRef: React.RefCallback<HTMLButtonElement>
  /** `edit`: Alt- or Shift-click. */
  onActivate: (edit: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const suggested = t('bots.items.ask.suggested', 'Suggested')
  return (
    <button
      ref={buttonRef}
      type="button"
      disabled={disabled}
      data-bot-item-choice=""
      aria-pressed={pressed}
      aria-keyshortcuts={multi && position <= 9 ? String(position) : undefined}
      className={cn(
        QUICK_REPLY_ROW,
        'items-start py-[7.5px] outline-none disabled:pointer-events-none disabled:opacity-50',
        multi
          ? [
              MULTI_REPLY_ROW,
              'focus-visible:ring-1 data-chord-focus:ring-1',
              pressed
                ? 'bg-foreground/6 hover:bg-foreground/8 dark:bg-foreground/8 dark:hover:bg-foreground/11'
                : 'hover:bg-foreground/5'
            ]
          : [
              'focus:relative focus:z-10 focus:ring-2 focus:ring-ring/50',
              // The suggested row takes the card's own surface, lifted off the block's tint.
              reply.recommended
                ? 'bg-background hover:bg-background/70 dark:bg-muted dark:hover:bg-muted/70'
                : 'hover:bg-foreground/5 focus:bg-foreground/5'
            ]
      )}
      onPointerDown={(event) => {
        delete event.currentTarget.dataset.chordFocus
      }}
      onBlur={(event) => {
        // Switching windows also blurs, but the row keeps focus and its mark.
        if (event.currentTarget.ownerDocument.activeElement !== event.currentTarget) {
          delete event.currentTarget.dataset.chordFocus
        }
      }}
      onClick={(event) => onActivate(event.altKey || event.shiftKey)}
    >
      {multi ? (
        <span aria-hidden className={QUICK_REPLY_SLOT}>
          <span
            className={cn(
              'flex size-4 items-center justify-center rounded-[4px] border',
              pressed
                ? // The edge leans to the foreground: some app themes' primary is under 3:1 on the row.
                  'border-[color-mix(in_srgb,var(--foreground)_50%,var(--primary))] bg-primary text-primary-foreground'
                : 'border-muted-foreground'
            )}
          >
            {pressed ? <Check className="size-3" strokeWidth={3} /> : null}
          </span>
        </span>
      ) : (
        <span className={QUICK_REPLY_SLOT}>
          <QuickReplyKey label={String(position)} />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block break-words text-foreground">{reply.label}</span>
        {reply.detail ? (
          <span
            className={cn(
              'block break-words text-xs',
              multi ? ['mt-0.5', MULTI_REPLY_SECONDARY] : 'text-muted-foreground'
            )}
          >
            {reply.detail}
          </span>
        ) : null}
      </span>
      {reply.recommended ? (
        <span title={suggested} className={QUICK_REPLY_SLOT}>
          <Star
            role="img"
            aria-label={suggested}
            className="size-3.5 fill-current text-theme-accent"
          />
        </span>
      ) : null}
      {!multi && pressed ? (
        <span aria-hidden className={QUICK_REPLY_SLOT}>
          <Check className="size-3.5 text-theme-accent" />
        </span>
      ) : null}
      {multi ? <MultiReplyNumber label={String(position)} /> : null}
    </button>
  )
}
