import type React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'

type SearchHint = {
  empty: boolean
  pausedMatches: number
  hasOtherFilters: boolean
  clearSearch: () => void
  /** Set while the search's own status filter is on. */
  clearStatuses?: () => void
}

/** A filtered-out list, an empty search, or matching paused bots below the visible results. */
export function BotSidebarFilterHint({
  focusRef,
  search
}: {
  focusRef: React.RefObject<HTMLInputElement | HTMLButtonElement | null>
  search?: SearchHint
}): React.JSX.Element {
  const t = useTranslate()
  const paused = search && search.pausedMatches > 0
  // The search's own filter goes first, so the saved list filters stay as they are.
  const clearStatuses = paused && !search.hasOtherFilters ? undefined : search?.clearStatuses
  const clearFilters = !search || search.hasOtherFilters || clearStatuses !== undefined
  const recover = (event: React.MouseEvent<HTMLButtonElement>): void => {
    if (clearStatuses) {
      clearStatuses()
    } else if (!search || search.hasOtherFilters) {
      // Leave the sort order and worker visibility alone.
      appStoreActions.setBotSidebarView({
        hidePausedBots: false,
        hideSleepingBots: false,
        hideFailedBots: false,
        hidePoppedOutBots: false,
        hideSharedBots: false
      })
      appStoreActions.setBotsVisibleHostIds(null)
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
        {!search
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
        {clearFilters
          ? t('bots.items.filter.clearAll', 'Clear filters')
          : paused
            ? t('bots.search.showPaused', 'Show paused bots')
            : t('bots.search.clear', 'Clear search')}
      </Button>
    </div>
  )
}
