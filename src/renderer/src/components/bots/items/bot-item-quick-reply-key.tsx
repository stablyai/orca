import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'

export function BotItemQuickReplyKey({ label }: { label: string }): React.JSX.Element {
  return (
    <ShortcutKeyCombo
      keys={[label]}
      size="compact"
      className="shrink-0"
      keyCapClassName="min-w-4.5"
    />
  )
}
