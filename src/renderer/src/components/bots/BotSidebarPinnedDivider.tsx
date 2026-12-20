import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'

/** Between the pinned rows and the rest of the Bots list. */
export function BotSidebarPinnedDivider(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="separator"
      aria-label={t('bots.row.pinned', 'Pinned')}
      className="mx-2 my-1 h-px bg-border"
    />
  )
}
