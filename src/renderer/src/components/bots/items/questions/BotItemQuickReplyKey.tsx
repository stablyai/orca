import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { cn } from '@/lib/class-names'

/** A quick reply row's box, on every kind of row. */
export const QUICK_REPLY_ROW =
  'flex min-h-[34px] w-full items-center gap-2 rounded-md px-2 text-left text-[13px] leading-[19px]'
/** One line of the row's text, to center a key or icon on. */
export const QUICK_REPLY_SLOT = 'flex h-[19px] shrink-0 items-center'

/** The key that picks a row. */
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

/** A pick-several row: a fill means picked and a thin line means focus, so both can show at once. */
export const MULTI_REPLY_ROW = 'gap-2.5 not-first:mt-0.5 ring-muted-foreground ring-inset'
/** Secondary text on those rows: plain muted falls under 4.5:1 on a picked row in some app themes. */
export const MULTI_REPLY_SECONDARY =
  'text-[color-mix(in_srgb,var(--foreground)_60%,var(--muted-foreground))]'

/** The key that picks a pick-several row, quiet at the row's end: its checkbox leads. */
export function MultiReplyNumber({ label }: { label: string }): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={cn(
        QUICK_REPLY_SLOT,
        'w-4 justify-center text-xs tabular-nums',
        MULTI_REPLY_SECONDARY
      )}
    >
      {label}
    </span>
  )
}
