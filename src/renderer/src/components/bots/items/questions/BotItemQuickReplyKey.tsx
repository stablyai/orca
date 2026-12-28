import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'

/** A quick reply row's box, on every kind of row. */
export const QUICK_REPLY_ROW =
  'flex min-h-[36px] w-full items-center gap-2.5 rounded-md border px-2.5 shadow-xs text-left text-[13px] leading-[19px] transition-colors'
/** An unpicked row, lifted off the comment card's tint. */
export const QUICK_REPLY_REST =
  'border-foreground/14 bg-background dark:bg-foreground/[0.03] hover:border-foreground/30'
/** One line of the row's text, to center a key or icon on. */
export const QUICK_REPLY_SLOT = 'flex h-[19px] shrink-0 items-center'

/** The key that sends typed words. */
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
