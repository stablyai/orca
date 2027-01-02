import type React from 'react'
import { Laptop, Server } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'

export type BotHostOriginBadgeInfo = {
  readonly label: string
  readonly title: string
  readonly isLocal: boolean
}

/** Subtle server/device badge for bots in flat, recent-sorted, pinned, or search views across hosts. */
export function BotHostOriginBadge({
  badge
}: {
  badge: BotHostOriginBadgeInfo
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Badge
      variant="hostContext"
      className="max-w-24"
      title={badge.title}
      aria-label={t('bots.row.runsOn', 'Runs on {{host}}', { host: badge.title })}
    >
      {badge.isLocal ? <Laptop aria-hidden="true" /> : <Server aria-hidden="true" />}
      <span className="truncate">{badge.label}</span>
    </Badge>
  )
}
