import React from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { ShortcutKeyCombo } from './ShortcutKeyCombo'

/** The keys of the "select 1–9" shortcut that reaches the row it sits over; the parent must be positioned. */
export function IndexShortcutBadge({
  keys
}: {
  keys: string[] | undefined
}): React.JSX.Element | null {
  if (!keys) {
    return null
  }
  return (
    <span
      aria-hidden
      data-index-shortcut-badge=""
      // Hovering the row uncovers its close and action buttons, which an always-shown badge would hide.
      className="pointer-events-none absolute top-1/2 right-1.5 z-20 flex -translate-y-1/2 rounded bg-secondary [:hover>&]:opacity-0"
    >
      {/* One cap on an opaque backing: separate caps and their "+" let the row's text show through. */}
      <ShortcutKeyCombo keys={[keys.join(getShortcutPlatform() === 'darwin' ? '' : '+')]} />
    </span>
  )
}
