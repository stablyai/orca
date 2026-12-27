// The archive of agent messages: what the owner cleared, or an agent took back, newest first.
import React, { Fragment } from 'react'
import { ArrowLeft } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { useOwnerMessageArchive } from './owner-message-archive'
import { startOfLocalDay, useActivityDayLabel } from './activity-inbox-day'
import { ActivityInboxArchiveRow } from './ActivityInboxArchiveRow'
import { ActivityInboxArchiveSourceDelete } from './ActivityInboxArchiveSourceDelete'
import { ActivityInboxReadFailed } from './ActivityInboxReadFailed'

export function ActivityInboxArchive({ onBack }: { onBack: () => void }): React.JSX.Element {
  const t = useTranslate()
  const dayLabel = useActivityDayLabel()
  const archive = useOwnerMessageArchive()
  const { messages } = archive
  const readFailed = t('activityInbox.archiveReadFailed', "Couldn't read the archive.")
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-2 pb-1.5">
        <Button variant="ghost-muted" size="xs" onClick={onBack}>
          <ArrowLeft />
          {t('activityInbox.archive', 'Archive')}
        </Button>
        <span className="ml-auto">
          <ActivityInboxArchiveSourceDelete messages={messages ?? []} onDelete={archive.remove} />
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-1.5 pt-1.5 pb-2 scrollbar-sleek">
        {messages && messages.length > 0 ? (
          <div role="list" aria-label={t('activityInbox.archive', 'Archive')} className="isolate">
            {messages.map((message, index) => {
              const before = messages[index - 1]
              return (
                <Fragment key={message.id}>
                  {!before ||
                  startOfLocalDay(before.closedAt) !== startOfLocalDay(message.closedAt) ? (
                    <div role="presentation" className="px-1.5 py-1 text-2xs text-muted-foreground">
                      {dayLabel(message.closedAt)}
                    </div>
                  ) : null}
                  <ActivityInboxArchiveRow
                    message={message}
                    isFirst={index === 0}
                    deleting={archive.deleting.has(message.id)}
                    onDelete={() => archive.remove([message.id])}
                  />
                </Fragment>
              )
            })}
          </div>
        ) : messages && !archive.failed ? (
          <p className="px-2 py-3 text-center text-xs text-muted-foreground">
            {t('activityInbox.archiveEmpty', 'The archive is empty.')}
          </p>
        ) : null}
        {archive.failed ? (
          <ActivityInboxReadFailed text={readFailed} onRetry={archive.retry} />
        ) : null}
        {archive.truncated ? (
          <div className="flex items-center gap-2 px-2 pt-2 text-2xs text-muted-foreground">
            <span>{t('activityInbox.archiveTruncated', 'Older messages are not shown.')}</span>
            {archive.canShowOlder ? (
              <Button variant="link-muted" size="inlineInherit" onClick={archive.showOlder}>
                {t('activityInbox.archiveShowOlder', 'Show older')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
