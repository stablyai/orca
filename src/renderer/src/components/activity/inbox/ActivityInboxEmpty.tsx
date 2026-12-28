import React from 'react'
import { CheckCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

/** `onShowRead` when Unreads is hiding read rows, `onClearFilters` when status/search filters hide rows. */
export function ActivityInboxEmpty({
  messagesOnly = false,
  onShowRead,
  onClearFilters
}: {
  messagesOnly?: boolean
  onShowRead?: () => void
  onClearFilters?: () => void
} = {}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col items-center gap-1.5 px-6 py-10 text-center">
      <CheckCheck className="size-5 text-muted-foreground" aria-hidden />
      <span className="text-[13px] font-medium text-foreground">
        {onClearFilters || onShowRead
          ? t('activityInbox.noMatchingActivity', 'No matching activity')
          : messagesOnly
            ? t('activityInbox.noMessages', 'No messages from agents')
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
        <span className="self-stretch -mx-2 text-balance text-xs leading-relaxed text-muted-foreground">
          {messagesOnly
            ? t(
                'activityInbox.noMessagesDetail',
                'Notes and questions agents send you appear here.'
              )
            : t('activityInbox.caughtUpDetail', 'Agent notifications appear here.')}
        </span>
      )}
    </div>
  )
}

/** What stands in for the rows when none show; `silent` while something else says why, or nothing can yet. */
export function ActivityInboxNoRows({
  silent,
  messagesOnly,
  hasRows,
  unreadsOnly,
  onShowRead,
  onClearFilters
}: {
  silent: boolean
  messagesOnly: boolean
  /** The view has rows that Unreads or a filter hides. */
  hasRows: boolean
  unreadsOnly: boolean
  onShowRead: () => void
  onClearFilters: (() => void) | undefined
}): React.JSX.Element | null {
  if (silent) {
    return null
  }
  return (
    <ActivityInboxEmpty
      messagesOnly={messagesOnly}
      onClearFilters={hasRows ? onClearFilters : undefined}
      onShowRead={hasRows && unreadsOnly ? onShowRead : undefined}
    />
  )
}
