import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { MAIN_WINDOW_KEY } from '../../../../shared/window-ownership/window-claims'
import type { WindowMoveDestination } from '../../../../shared/window-ownership/window-ownership-contracts'

/** Renders a Move to Window label within `max-w-52`, shortening only names so `and N more` never clips. */
export function WindowDestinationLabel({
  destination
}: {
  destination: WindowMoveDestination
}): React.JSX.Element {
  const t = useTranslate()
  if (destination.kind === 'main' && destination.windowKey === MAIN_WINDOW_KEY) {
    return (
      <span className="max-w-52 truncate">{t('sidebar.windowMenu.mainWindow', 'Main Window')}</span>
    )
  }
  if (destination.namesLabel && destination.overflowLabel) {
    return (
      <span className="flex min-w-0 max-w-52 items-baseline">
        <span className="min-w-0 truncate">{destination.namesLabel}</span>
        <span className="shrink-0 whitespace-pre"> {destination.overflowLabel}</span>
      </span>
    )
  }
  return <span className="max-w-52 truncate">{destination.label}</span>
}
