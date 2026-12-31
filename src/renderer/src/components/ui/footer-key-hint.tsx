import React from 'react'
import { cn } from '@/lib/class-names'

/** A key in the footer of a search dialog; elsewhere use ShortcutKeyCombo. */
export function FooterKeyHint({
  children,
  compact = false
}: {
  children: React.ReactNode
  compact?: boolean
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'border border-border/60 bg-muted/35 font-medium text-foreground/85',
        compact
          ? 'inline-flex h-[17px] min-w-[16px] items-center justify-center rounded-[4px] px-[3.5px] text-[9.5px] leading-none'
          : 'rounded-full px-2 py-0.5 text-[10px]'
      )}
    >
      {children}
    </span>
  )
}
