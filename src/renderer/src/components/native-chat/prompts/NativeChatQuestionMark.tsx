import { Check, Circle } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'

/** Draws the shared Checkbox / RadioGroupItem look; the row's button carries the semantics. */
export function NativeChatQuestionMark({
  multi,
  checked
}: {
  multi: boolean
  checked: boolean
}): React.JSX.Element {
  return multi ? (
    <span
      aria-hidden
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-[4px] border shadow-xs',
        checked
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-input bg-background dark:border-muted-foreground/60'
      )}
    >
      {checked ? <Check className="size-3.5" /> : null}
    </span>
  ) : (
    <span
      aria-hidden
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-full border text-primary',
        checked ? 'border-primary' : 'border-input dark:border-muted-foreground/60'
      )}
    >
      {checked ? <Circle className="size-2 fill-current" /> : null}
    </span>
  )
}

/** The digit that picks a row, shown at the row's end. */
export function NativeChatQuestionKeyHint({ keyLabel }: { keyLabel: string }): React.JSX.Element {
  return (
    <span aria-hidden className="shrink-0">
      <ShortcutKeyCombo keys={[keyLabel]} size="compact" />
    </span>
  )
}
