import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { cn } from '@/lib/class-names'
import type { ShortcutKeyComboDetails } from '@/lib/keyboard/useShortcutLabel'

export function StartPageShortcut({
  keys,
  doubleTap,
  size = 'chip'
}: Partial<ShortcutKeyComboDetails> & {
  /** `compact` for a tooltip, where the chip's muted text is too faint. */
  size?: 'chip' | 'compact'
}) {
  return keys?.length ? <ShortcutKeyCombo keys={keys} doubleTap={doubleTap} size={size} /> : null
}

/** What is left to press while `heldKeys` are down, on the control's corner. */
export function HeldShortcutBadge({
  shortcut,
  heldKeys,
  shown
}: {
  shortcut: ShortcutKeyComboDetails | undefined
  heldKeys: readonly string[]
  shown: boolean
}): React.JSX.Element | null {
  if (!shortcut || shortcut.doubleTap || !heldKeys.every((key) => shortcut.keys.includes(key))) {
    return null
  }
  const rest = shortcut.keys.filter((key) => !heldKeys.includes(key))
  return rest.length ? (
    <span
      aria-hidden="true"
      data-held-shortcut={shown ? 'shown' : 'hidden'}
      className={cn(
        'pointer-events-none absolute -top-2 -right-0.5 z-10 flex h-3.5 min-w-3.5 items-center justify-center rounded border border-border bg-popover px-0.75 text-2xs leading-none font-medium text-foreground tabular-nums transition-opacity duration-100',
        !shown && 'opacity-0'
      )}
    >
      <ShortcutKeyCombo keys={rest} size="badge" />
    </span>
  ) : null
}
