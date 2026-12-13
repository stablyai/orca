import { Check, Star } from 'lucide-react'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { cn } from '@/lib/class-names'
import type { BotItemQuickReply } from '../../../../../shared/bots/bot-item-ask'

export const QUICK_REPLY_ROW =
  'flex min-h-[34px] w-full items-center gap-2 rounded-md px-2 text-left text-[13px] leading-[19px]'
export const QUICK_REPLY_OPTION_SLOT = 'flex h-[19px] shrink-0 items-center'

export function QuickReplyKey({ label }: { label: string }): React.JSX.Element {
  return (
    <ShortcutKeyCombo
      keys={[label]}
      size="compact"
      className="shrink-0"
      keyCapClassName="min-w-4.5"
    />
  )
}

/** One quick reply's row: its key, a checkbox when `multi`, the words, and a star when suggested. */
export function BotItemQuickReplyOption({
  reply,
  index,
  multi,
  on,
  pressed,
  suggested,
  onClick
}: {
  reply: BotItemQuickReply
  index: number
  multi: boolean
  on: boolean
  pressed: boolean | undefined
  suggested: string
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={cn(
        QUICK_REPLY_ROW,
        'items-start py-[7.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        // The suggested row takes the card's own surface, lifted off the block's tint.
        reply.recommended
          ? 'bg-background hover:bg-background/70 dark:bg-muted dark:hover:bg-muted/70'
          : multi && on
            ? 'bg-foreground/[0.06] hover:bg-foreground/[0.08] dark:bg-foreground/[0.08] dark:hover:bg-foreground/[0.11]'
            : 'hover:bg-foreground/5'
      )}
      onClick={onClick}
    >
      <span className={QUICK_REPLY_OPTION_SLOT}>
        <QuickReplyKey label={String(index + 1)} />
      </span>
      {multi ? (
        <span aria-hidden className={QUICK_REPLY_OPTION_SLOT}>
          <span
            className={cn(
              'flex size-3.5 items-center justify-center rounded-[4px] border',
              on
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-muted-foreground/45 bg-background dark:border-muted-foreground/60'
            )}
          >
            {on ? <Check className="size-2.5" strokeWidth={3} /> : null}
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
        <span title={suggested} className={QUICK_REPLY_OPTION_SLOT}>
          <Star
            role="img"
            aria-label={suggested}
            className="size-3.5 fill-current text-theme-accent"
          />
        </span>
      ) : null}
      {!multi && on ? (
        <span aria-hidden className={QUICK_REPLY_OPTION_SLOT}>
          <Check className="size-3.5 text-theme-accent" />
        </span>
      ) : null}
    </button>
  )
}
