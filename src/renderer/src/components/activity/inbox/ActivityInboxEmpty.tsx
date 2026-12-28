import React from 'react'
import { CheckCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useOwnerMessagesReadFailed } from './owner-messages'

/** `onShowRead` when Unreads is hiding read rows, `onClearFilters` when status/search filters hide rows. */
export function ActivityInboxEmpty({
  messagesOnly = false,
  onShowRead,
  onClearFilters
}: {
  messagesOnly?: boolean
  onShowRead?: () => void
  onClearFilters?: () => void
} = {}): React.JSX.Element | null {
  const t = useTranslate()
  const readFailed = useOwnerMessagesReadFailed()
  // Unread messages are unknown, not absent.
  if (readFailed && messagesOnly) {
    return null
  }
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
