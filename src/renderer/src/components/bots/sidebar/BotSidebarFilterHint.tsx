import type React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { canPin, readBotPins, setBotPinsOnly } from './ordering/bot-pins'

type SearchHint = {
  empty: boolean
  pausedMatches: number
  hasOtherFilters: boolean
  clearSearch: () => void
}

/** A filtered-out list, an empty search, or matching paused bots below the visible results. */
export function BotSidebarFilterHint({
  focusRef,
  pinnedOnlyEmpty = false,
  search
}: {
  focusRef: React.RefObject<HTMLInputElement | HTMLButtonElement | null>
  /** True when Pinned only is enabled with zero pinned bots in the sidebar. */
  pinnedOnlyEmpty?: boolean
  search?: SearchHint
}): React.JSX.Element {
  const t = useTranslate()
  const paused = search && search.pausedMatches > 0
  const showAllPinnedOnly = !search && pinnedOnlyEmpty
  const clearFilters = !showAllPinnedOnly && (!search || search.hasOtherFilters)
  const recover = (event: React.MouseEvent<HTMLButtonElement>): void => {
    if (showAllPinnedOnly || !search || search.hasOtherFilters) {
      const { botSidebarView, botsVisibleHostIds } = useAppStore.getState()
      if (
        botSidebarView.hidePausedBots ||
        botSidebarView.hideSleepingBots ||
        botSidebarView.hidePoppedOutBots ||
        botSidebarView.hideSharedBots
      ) {
        // Leave the sort order and worker visibility alone.
        appStoreActions.setBotSidebarView({
          hidePausedBots: false,
          hideSleepingBots: false,
          hidePoppedOutBots: false,
          hideSharedBots: false
        })
      }
      if (botsVisibleHostIds !== null) {
        appStoreActions.setBotsVisibleHostIds(null)
      }
      if (canPin() && readBotPins().pinnedOnly) {
        setBotPinsOnly(false)
      }
    } else if (paused) {
      appStoreActions.setBotSidebarView({ hidePausedBots: false })
    } else {
      search.clearSearch()
      return
    }
    if (search || event.detail === 0) {
      focusRef.current?.focus()
    }
  }
  return (
    <div
      data-bot-filter-hint=""
      className={cn(
        'flex shrink-0 gap-x-2 gap-y-1 py-1 text-xs text-muted-foreground',
        !search
          ? 'flex-col items-start px-4'
          : search.empty
            ? 'flex-col items-center px-3 text-center'
            : 'flex-wrap items-center px-3'
      )}
    >
      <span className="min-w-0 break-words">
        {showAllPinnedOnly
          ? t('bots.options.noPinned', 'No pinned bots.')
          : !search
            ? t('bots.options.noneMatch', 'No bots match these filters.')
            : paused
              ? t('bots.search.pausedMatches', '{{count}} paused matches', {
                  count: search.pausedMatches,
                  defaultValue_one: '{{count}} paused match'
                })
              : t('bots.search.noMatches', 'No matches')}
      </span>
      <Button
        type="button"
        variant="link"
        size="inlineText"
        className="max-w-full whitespace-normal"
        onClick={recover}
      >
        {showAllPinnedOnly
          ? t('bots.options.showAll', 'Show all bots')
          : clearFilters
            ? t('bots.items.filter.clearAll', 'Clear filters')
            : paused
              ? t('bots.search.showPaused', 'Show paused bots')
              : t('bots.search.clear', 'Clear search')}
      </Button>
    </div>
  )
}
