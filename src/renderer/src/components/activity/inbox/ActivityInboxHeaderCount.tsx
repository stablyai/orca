import React, { useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '@/i18n/use-translate'
import type { ActivityInboxEntry } from './activity-inbox-entries'

type CountTransition = {
  count: number
  from: number | null
  seq: number
}

/** Counts the filtered list, excluding rows kept only because they were opened. */
export function ActivityInboxHeaderCount({
  rows,
  target,
  pending = false
}: {
  /** The rows the list shows. */
  rows: readonly Pick<ActivityInboxEntry, 'gone' | 'openedOnly'>[]
  target: HTMLElement | null | undefined
  pending?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const count = useMemo(
    () => rows.reduce((total, entry) => (entry.gone || entry.openedOnly ? total : total + 1), 0),
    [rows]
  )
  // Track last committed count so pure CSS transitions run only on real changes without extra renders or timers.
  const settledRef = useRef<CountTransition | null>(null)
  const settled = settledRef.current
  const active = !pending && Boolean(target)
  const from =
    !active || settled === null ? null : settled.count === count ? settled.from : settled.count
  const seq =
    !active || settled === null ? 0 : settled.count === count ? settled.seq : settled.seq + 1

  useEffect(() => {
    settledRef.current = active ? { count, from, seq } : null
  }, [active, count, from, seq])

  if (!target) {
    return null
  }

  const showVisual = !pending && (count > 0 || (from !== null && from > 0))
  const direction = from !== null && count < from ? 'down' : 'up'

  return createPortal(
    <>
      {showVisual ? (
        <span
          aria-hidden
          className="relative inline-flex shrink-0 items-center overflow-y-clip whitespace-nowrap text-xs font-normal tabular-nums text-muted-foreground/70 select-none"
        >
          {from !== null && from > 0 ? (
            <span
              key={`out-${seq}`}
              className={`pointer-events-none absolute inset-y-0 start-0 ${
                direction === 'down' ? 'activity-count-out-down' : 'activity-count-out-up'
              }`}
            >
              {from}
            </span>
          ) : null}
          {count > 0 ? (
            <span
              key={`in-${seq}`}
              className={
                from !== null
                  ? direction === 'down'
                    ? 'activity-count-in-down'
                    : 'activity-count-in-up'
                  : undefined
              }
            >
              {count}
            </span>
          ) : (
            <span>&#8203;</span>
          )}
        </span>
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
