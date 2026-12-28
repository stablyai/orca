// The archive of agent messages: what the owner cleared, or an agent took back, newest first.
import React, { useCallback, useMemo, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import type { ArchivedOwnerMessage } from '#shared/owner-messages/owner-message'
import { useOwnerMessageArchive } from './owner-message-archive'
import { startOfLocalDay, useActivityDayLabel } from './activity-inbox-day'
import { ActivityInboxArchiveRow } from './ActivityInboxArchiveRow'
import { ActivityInboxArchiveSourceDelete } from './ActivityInboxArchiveSourceDelete'
import { ActivityInboxReadFailed } from './ActivityInboxReadFailed'

type ArchiveListRow =
  | { key: string; day: number }
  | { key: string; message: ArchivedOwnerMessage; isFirst: boolean }

// A row with a 12-line preview; rows measure themselves once mounted.
const ROW_HEIGHT_ESTIMATE_PX = 180
const rowKey = (row: ArchiveListRow): string => row.key

function withDayHeadings(messages: readonly ArchivedOwnerMessage[]): ArchiveListRow[] {
  const rows: ArchiveListRow[] = []
  let day: number | null = null
  for (const [index, message] of messages.entries()) {
    const closedOn = startOfLocalDay(message.closedAt)
    if (closedOn !== day) {
      day = closedOn
      rows.push({ key: `day:${closedOn}`, day: closedOn })
    }
    rows.push({ key: message.id, message, isFirst: index === 0 })
  }
  return rows
}

export function ActivityInboxArchive({ onBack }: { onBack: () => void }): React.JSX.Element {
  const t = useTranslate()
  const dayLabel = useActivityDayLabel()
  const archive = useOwnerMessageArchive()
  const { messages, deleting, remove, bodies, readBody } = archive
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const rows = useMemo(() => withDayHeadings(messages ?? []), [messages])
  const renderRow = useCallback(
    (row: ArchiveListRow) =>
      'day' in row ? (
        <div
          key={row.key}
          role="presentation"
          className="px-1.5 py-1 text-2xs text-muted-foreground"
        >
          {dayLabel(row.day)}
        </div>
      ) : (
        <ActivityInboxArchiveRow
          key={row.key}
          message={row.message}
          isFirst={row.isFirst}
          deleting={deleting.has(row.message.id)}
          onDelete={() => remove([row.message.id])}
          wholeBody={bodies.get(row.message.id)}
          onReadBody={readBody}
        />
      ),
    [bodies, dayLabel, deleting, readBody, remove]
  )
  const readFailed = t('activityInbox.archiveReadFailed', "Couldn't read the archive.")
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-2 pb-1.5">
        <Button variant="ghost-muted" size="xs" onClick={onBack}>
          <ArrowLeft />
          {t('activityInbox.archive', 'Archive')}
        </Button>
        <span className="ml-auto">
          <ActivityInboxArchiveSourceDelete
            disabled={!messages || messages.length === 0}
            onDelete={archive.removeSource}
          />
        </span>
      </div>
      <div
        ref={setScrollElement}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto px-1.5 pt-1.5 pb-2 scrollbar-sleek"
      >
        {rows.length > 0 ? (
          <div role="list" aria-label={t('activityInbox.archive', 'Archive')} className="isolate">
            <VirtualizedList
              rows={rows}
              getRowKey={rowKey}
              renderRow={renderRow}
              scrollElement={scrollElement}
              estimateRowHeightPx={ROW_HEIGHT_ESTIMATE_PX}
            />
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
              <Button
                variant="link-muted"
                size="inlineInherit"
                disabled={archive.showingOlder}
                onClick={archive.showOlder}
              >
                {t('activityInbox.archiveShowOlder', 'Show older')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
