import { useEffect, useRef, useState } from 'react'
import { CheckCircle2 } from 'lucide-react'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import type { Bot } from '../../../../../shared/bot-types'
import type { ResumeFailureAction } from '../failures/native-chat-resume-failure-guidance'
import type { ResumeCandidate } from '../tree/native-chat-resume-on-restart-grouping'
import type {
  ResumeToastRow,
  ResumeToastRowState,
  ResumeToastView
} from './native-chat-resume-toast-view'
import { NativeChatResumeToastRow } from './NativeChatResumeToastRow'

function groupHeading(state: ResumeToastRowState, count: number, t: Translate): string {
  if (state === 'needs-you') {
    return t('auto.components.NativeChatResumeToast.groupNeedsYou', 'Need you · {{count}}', {
      count,
      defaultValue_one: 'Needs you · {{count}}'
    })
  }
  if (state === 'resuming') {
    return t('auto.components.NativeChatResumeToast.groupResuming', 'Resuming · {{count}}', {
      count,
      defaultValue_one: 'Resuming · {{count}}'
    })
  }
  return t('auto.components.NativeChatResumeToast.groupStopped', 'Stopped · {{count}}', {
    count,
    defaultValue_one: 'Stopped · {{count}}'
  })
}

export function NativeChatResumeToastList({
  view,
  expanded,
  rowName,
  botFor,
  listedAt,
  remote,
  onRowAction
}: {
  view: ResumeToastView
  expanded: boolean
  rowName: (row: ResumeToastRow) => string
  botFor?: (candidate: ResumeCandidate) => Bot | null
  listedAt: number
  remote: boolean
  onRowAction: (action: ResumeFailureAction, sessionId: string) => void
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const t = useTranslate()
  const scrollerRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const [moreBelow, setMoreBelow] = useState(false)
  const grouped = view.phase !== 'offer' && view.rows.some((row) => row.state !== 'resumed')
  const listed = grouped ? view.rows.filter((row) => row.state !== 'resumed') : view.rows
  const stateCounts = new Map<ResumeToastRowState, number>()
  if (grouped) {
    for (const row of listed) {
      stateCounts.set(row.state, (stateCounts.get(row.state) ?? 0) + 1)
    }
  }
  useEffect(() => {
    const scroller = scrollerRef.current
    const list = listRef.current
    if (!expanded || !scroller || !list) {
      setMoreBelow(false)
      return
    }
    const sync = (): void => setMoreBelow(hasMoreBelow(scroller))
    sync()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(sync)
    observer.observe(scroller)
    observer.observe(list)
    return () => observer.disconnect()
  }, [expanded])

  return (
    <>
      <div className="relative">
        <div
          ref={scrollerRef}
          className="scrollbar-sleek max-h-64 overflow-y-auto"
          onScroll={(event) => setMoreBelow(hasMoreBelow(event.currentTarget))}
        >
          <ul
            ref={listRef}
            aria-label={t('auto.components.NativeChatResumeToast.listLabel', 'Agents')}
            className="p-1"
          >
            {listed.flatMap((row, index) => {
              const rowEl = (
                <NativeChatResumeToastRow
                  key={`row:${row.candidate.sessionId}`}
                  row={row}
                  name={rowName(row)}
                  bot={expanded ? (botFor?.(row.candidate) ?? null) : undefined}
                  age={formatUiShortTimeAgo(row.candidate.recordedAt, intlLocale, listedAt)}
                  busy={view.phase === 'resuming'}
                  remote={remote}
                  onAction={onRowAction}
                />
              )
              if (!grouped || listed[index - 1]?.state === row.state) {
                return [rowEl]
              }
              return [
                <li
                  key={`heading:${row.state}`}
                  aria-hidden="true"
                  className={`px-2 pb-0.5 text-2xs font-medium tracking-wide text-muted-foreground uppercase tabular-nums ${index === 0 ? 'pt-1' : 'pt-2'}`}
                >
                  {groupHeading(row.state, stateCounts.get(row.state) ?? 1, t)}
                </li>,
                rowEl
              ]
            })}
          </ul>
        </div>
        {moreBelow && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-popover to-transparent" />
        )}
      </div>
      {grouped && view.counts.resumed > 0 && (
        <p className="flex min-w-0 items-center gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground">
          <span className="inline-flex size-4 shrink-0 items-center justify-center">
            <CheckCircle2 aria-hidden="true" className="size-3.5 text-status-success" />
          </span>
          <span className="min-w-0 truncate">
            {t('auto.components.NativeChatResumeToast.resumedCount', 'Resumed {{count}}', {
              count: view.counts.resumed,
              defaultValue_one: 'Resumed {{count}}'
            })}
          </span>
        </p>
      )}
    </>
  )
}

function hasMoreBelow(list: HTMLElement): boolean {
  return list.scrollTop + list.clientHeight < list.scrollHeight - 2
}
