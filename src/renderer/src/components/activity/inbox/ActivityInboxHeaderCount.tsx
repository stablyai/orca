import React, { useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '@/i18n/use-translate'
import type { ActivityInboxEntry } from './activity-inbox-entries'

type CountedRow = Pick<ActivityInboxEntry, 'gone' | 'openedOnly'> & {
  read?: boolean
  todo?: true
  waitsForYou?: true
}

type ActivityCountStyle = React.CSSProperties & { '--activity-count': number }

/** Counts the filtered list, excluding rows kept only because they were opened. */
export function ActivityInboxHeaderCount({
  rows,
  unreadsOnly = false,
  target,
  pending = false
}: {
  /** The rows the list shows. */
  rows: readonly CountedRow[]
  /** Under Unreads, a read row that is no to-do and waits on no one is listed only because it was opened. */
  unreadsOnly?: boolean
  target: HTMLElement | null | undefined
  pending?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const count = useMemo(
    () =>
      rows.reduce(
        (total, entry) =>
          entry.gone ||
          entry.openedOnly ||
          (unreadsOnly && entry.read && !entry.todo && !entry.waitsForYou)
            ? total
            : total + 1,
        0
      ),
    [rows, unreadsOnly]
  )
  if (!target) {
    return null
  }
  const countStyle: ActivityCountStyle = { '--activity-count': count }
  return createPortal(
    <>
      {!pending && count > 0 ? (
        <span
          aria-hidden
          className="activity-count-tween shrink-0 whitespace-nowrap text-xs font-normal tabular-nums text-muted-foreground/70 select-none"
          style={countStyle}
        />
      ) : null}
      <span role="status" className="sr-only">
        {pending ? null : (
          <>
            {' '}
            {t('activityInbox.rowCount', '{{count}} items', {
              count,
              defaultValue_one: '{{count}} item'
            })}
          </>
        )}
      </span>
    </>,
    target
  )
}
