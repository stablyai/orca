import { Check, Star } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotItemQuickReply } from '../../../../../../shared/bots/items/bot-item-ask'
import { QUICK_REPLY_ROW, QUICK_REPLY_SLOT, QuickReplyKey } from './BotItemQuickReplyKey'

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
      aria-pressed={pressed}
      className={cn(
        QUICK_REPLY_ROW,
        'items-start py-[7.5px] outline-none focus:relative focus:z-10 focus:ring-2 focus:ring-ring/50 disabled:pointer-events-none disabled:opacity-50',
        // The suggested row takes the card's own surface, lifted off the block's tint.
        reply.recommended
          ? 'bg-background hover:bg-background/70 dark:bg-muted dark:hover:bg-muted/70'
          : multi && pressed
            ? 'bg-foreground/[0.06] hover:bg-foreground/[0.08] focus:bg-foreground/[0.08] dark:bg-foreground/[0.08] dark:hover:bg-foreground/[0.11] dark:focus:bg-foreground/[0.11]'
            : 'hover:bg-foreground/5 focus:bg-foreground/5'
      )}
      onClick={(event) => onActivate(event.altKey || event.shiftKey)}
    >
      <span className={QUICK_REPLY_SLOT}>
        <QuickReplyKey label={String(position)} />
      </span>
      {multi ? (
        <span aria-hidden className={QUICK_REPLY_SLOT}>
          <span
            className={cn(
              'flex size-3.5 items-center justify-center rounded-[4px] border',
              pressed
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-muted-foreground/45 bg-background dark:border-muted-foreground/60'
            )}
          >
            {pressed ? <Check className="size-2.5" strokeWidth={3} /> : null}
          </span>
        </span>
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="block break-words text-foreground">{reply.label}</span>
        {reply.detail ? (
          <span className="block break-words text-xs text-muted-foreground">{reply.detail}</span>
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
    </button>
  )
}
