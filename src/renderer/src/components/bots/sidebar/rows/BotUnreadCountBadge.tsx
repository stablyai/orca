import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'

/** Unread results beside a bot's name. The same flag that bolds the name decides whether it shows. */
export function BotUnreadCountBadge({ count }: { count: number }): React.JSX.Element {
  const t = useTranslate()
  const label =
    count === 1
      ? t('bots.row.unreadOne', '1 unread')
      : t('bots.row.unreadMany', '{{count}} unread', { count })
  return (
    <span className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-destructive px-1 text-3xs leading-none font-semibold text-destructive-foreground tabular-nums">
      <span aria-hidden>{count > 99 ? '99+' : count}</span>
      <span className="sr-only">{label}</span>
    </span>
  )
}
