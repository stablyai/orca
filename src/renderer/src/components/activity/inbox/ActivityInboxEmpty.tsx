import React from 'react'
import { CheckCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

/** Nothing needs you and every finished turn is read; `onShowRead` when Unreads is hiding read rows, `onClearFilters` when status/search filters hide rows. */
export function ActivityInboxEmpty({
  onShowRead,
  onClearFilters,
  showAllChats = false
}: {
  onShowRead?: () => void
  onClearFilters?: () => void
  showAllChats?: boolean
} = {}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col items-center gap-1.5 px-6 py-10 text-center">
      <CheckCheck className="size-5 text-muted-foreground" aria-hidden />
      <span className="text-[13px] font-medium text-foreground">
        {onClearFilters
          ? t('activityInbox.noMatchingActivity', 'No matching activity')
          : t('activityInbox.caughtUp', 'You’re all caught up')}
      </span>
      {onClearFilters ? (
        <Button type="button" variant="link" size="inlineText" onClick={onClearFilters}>
          {t('activityInbox.clearFilters', 'Clear filters')}
        </Button>
      ) : onShowRead ? (
        <Button type="button" variant="link" size="inlineText" onClick={onShowRead}>
          {t('activityInbox.showRead', 'Show read activity')}
        </Button>
      ) : (
        <span className="text-xs leading-relaxed text-muted-foreground">
          {showAllChats
            ? t('activityInbox.noChatsDetail', 'Running, waiting and finished chats show up here.')
            : t(
                'activityInbox.caughtUpDetail',
                'Agents waiting on you, bots with tasks for you and finished work show up here. Running agents stay on their workspace cards.'
              )}
        </span>
      )}
    </div>
  )
}
