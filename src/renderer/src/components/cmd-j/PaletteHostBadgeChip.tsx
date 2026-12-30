import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useWslHostDistro, WslHostMark } from '@/components/wsl-host-mark/WslHostMark'
import type { PaletteHostBadge } from './palette-host-badge'

export function PaletteHostBadgeChip({
  badge
}: {
  badge: PaletteHostBadge | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const wslDistro = useWslHostDistro(badge?.hostId)
  if (!badge) {
    return null
  }
  if (wslDistro) {
    return <WslHostMark distro={wslDistro} />
  }
  return (
    <span
      aria-label={t('auto.components.WorktreeJumpPalette.paletteHostBadge', 'Host: {{value0}}', {
        value0: badge.label
      })}
      className="max-w-[140px] truncate rounded-[6px] border border-border/60 bg-background px-1.5 py-px text-[9px] font-medium leading-normal text-muted-foreground/88"
    >
      {badge.label}
    </span>
  )
}
