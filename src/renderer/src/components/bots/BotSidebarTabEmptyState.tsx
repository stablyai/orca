import React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export type BotSidebarTabEmptyReason = 'empty' | 'paused' | 'sleeping' | 'filtered'

/** Inline empty state when a custom tab currently shows no rows. */
export function BotSidebarTabEmptyState({
  reason,
  onEditTab,
  onShowAll,
  onShowPaused,
  onShowSleeping,
  onResetFilters
}: {
  reason: BotSidebarTabEmptyReason
  onEditTab: () => void
  onShowAll: () => void
  onShowPaused: () => void
  onShowSleeping: () => void
  onResetFilters: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const message =
    reason === 'paused'
      ? t('bots.tabs.allPausedHidden', 'All bots in this tab are paused and hidden.')
      : reason === 'sleeping'
        ? t('bots.tabs.allSleepingHidden', 'All bots in this tab are sleeping and hidden.')
        : reason === 'filtered'
          ? t('bots.tabs.allFilteredHidden', 'All bots in this tab are hidden by active filters.')
          : t('bots.tabs.empty', 'No bots in this tab yet.')

  const primaryAction =
    reason === 'paused' ? (
      <Button type="button" variant="link" size="inlineText" onClick={onShowPaused}>
        {t('bots.tabs.showPaused', 'Show paused')}
      </Button>
    ) : reason === 'sleeping' ? (
      <Button type="button" variant="link" size="inlineText" onClick={onShowSleeping}>
        {t('bots.tabs.showSleeping', 'Show sleeping')}
      </Button>
    ) : reason === 'filtered' ? (
      <Button type="button" variant="link" size="inlineText" onClick={onResetFilters}>
        {t('bots.tabs.resetFilters', 'Show hidden')}
      </Button>
    ) : (
      <Button type="button" variant="link" size="inlineText" onClick={onEditTab}>
        {t('bots.tabs.addBots', 'Add bots…')}
      </Button>
    )

  return (
    <div className="flex flex-wrap items-center gap-x-1 px-3 py-2 text-xs text-muted-foreground">
      <span className="min-w-0 break-words">{message}</span>
      <span className="inline-flex items-center gap-1">
        <span aria-hidden="true">·</span>
        {primaryAction}
      </span>
      <span className="inline-flex items-center gap-1">
        <span aria-hidden="true">·</span>
        <Button type="button" variant="link" size="inlineText" onClick={onShowAll}>
          {t('bots.tabs.showAll', 'Show all')}
        </Button>
      </span>
    </div>
  )
}
