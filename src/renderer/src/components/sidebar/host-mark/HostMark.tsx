import React from 'react'
import { cn } from '@/lib/class-names'
import { solidMarkColors } from '../../../../../shared/appearance/mark-color'
import type { HostMarkAppearance } from '../../../../../shared/execution-host/appearance/host-mark-appearance'

/**
 * A host's identity tile: its color with the monogram knocked out. Renders nothing when the host has
 * no mark (local hosts, or before the host list loads), so callers keep their existing glyph.
 */
export function HostMark({
  mark,
  className
}: {
  mark: HostMarkAppearance | null | undefined
  className?: string
}): React.JSX.Element | null {
  if (!mark) {
    return null
  }
  const light = solidMarkColors(mark.color, 'light')
  const dark = solidMarkColors(mark.color, 'dark')
  const colors: React.CSSProperties & Record<`--host-mark-${string}`, string> = {
    '--host-mark-bg-light': light.background,
    '--host-mark-bg-dark': dark.background,
    '--host-mark-fg-light': light.foreground,
    '--host-mark-fg-dark': dark.foreground
  }
  return (
    <span
      data-host-mark={mark.monogram}
      aria-hidden
      className={cn(
        'inline-flex h-3.5 w-[19px] shrink-0 items-center justify-center gap-[0.1em] rounded-[4px] px-[3px] text-3xs font-semibold leading-none',
        'bg-(--host-mark-bg-light) text-(--host-mark-fg-light) dark:bg-(--host-mark-bg-dark) dark:text-(--host-mark-fg-dark)',
        className
      )}
      style={colors}
    >
      <span>{mark.monogram}</span>
      <span className="opacity-80">:</span>
    </span>
  )
}
