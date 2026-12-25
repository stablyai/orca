import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'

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
