import { Fragment, useEffect, useRef, useState } from 'react'
import { CheckCircle2 } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { formatShortTimeAgo } from '@/lib/time-format/short-time-ago'
import type { Bot } from '../../../../../shared/bot-types'
import type { ResumeFailureAction } from '../failures/native-chat-resume-failure-guidance'
import type { ResumeCandidate } from '../tree/native-chat-resume-on-restart-grouping'
import type {
  ResumeToastRow,
  ResumeToastRowState,
  ResumeToastView
} from './native-chat-resume-toast-view'
import { NativeChatResumeToastRow } from './NativeChatResumeToastRow'

function stateHeading(state: ResumeToastRowState, t: Translate): string {
  if (state === 'needs-you') {
    return t('auto.components.NativeChatResumeToast.stateNeedsYou', 'Needs you')
  }
  if (state === 'resuming') {
    return t('auto.components.NativeChatResumeToast.stateResuming', 'Resuming')
  }
  if (state === 'stopped') {
    return t('auto.components.NativeChatResumeToast.stateStopped', 'Stopped')
  }
  return t('auto.components.NativeChatResumeToast.stateResumed', 'Resumed')
}

/** Rows of one state in a run, in the view's order (needs you, resuming, stopped). */
function groupsOf(rows: readonly ResumeToastRow[]): [ResumeToastRowState, ResumeToastRow[]][] {
  const groups: [ResumeToastRowState, ResumeToastRow[]][] = []
  for (const row of rows) {
    const last = groups.at(-1)
    if (last && last[0] === row.state) {
      last[1].push(row)
    } else {
      groups.push([row.state, [row]])
    }
  }
  return groups
}

/**
 * The agents behind Details. Once something needs the person or is still going, each state gets
 * its own heading and count, and the agents that resumed fold into one quiet line; otherwise (the
 * offer, or everything resumed) each agent is listed.
 */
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
  const t = useTranslate()
  const listRef = useRef<HTMLUListElement>(null)
  const [moreBelow, setMoreBelow] = useState(false)
  const grouped = view.phase !== 'offer' && view.rows.some((row) => row.state !== 'resumed')
  const listed = grouped ? view.rows.filter((row) => row.state !== 'resumed') : view.rows
  const listedCount = listed.length
  useEffect(() => {
    if (expanded && listRef.current) {
      setMoreBelow(hasMoreBelow(listRef.current))
    }
  }, [expanded, listedCount])
  const row = (entry: ResumeToastRow): React.JSX.Element => (
    <NativeChatResumeToastRow
      key={entry.candidate.sessionId}
      row={entry}
      name={rowName(entry)}
      // Looked up once the list is open, so a report that leaves unopened loads no avatars.
      bot={expanded ? botFor?.(entry.candidate) : undefined}
      age={formatShortTimeAgo(entry.candidate.recordedAt, listedAt)}
      busy={view.phase === 'resuming'}
      remote={remote}
      onAction={onRowAction}
    />
  )
  return (
    <>
      <div className="relative">
        <ul
          ref={listRef}
          aria-label={t('auto.components.NativeChatResumeToast.listLabel', 'Agents')}
          className="scrollbar-sleek max-h-64 overflow-y-auto p-1"
          onScroll={(event) => setMoreBelow(hasMoreBelow(event.currentTarget))}
        >
          {grouped
            ? groupsOf(listed).map(([state, rows], index) => (
                <Fragment key={state}>
                  {/* Visual only: each row's mark already announces its state. */}
                  <li
                    aria-hidden="true"
                    className={`px-2 pb-0.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase ${index === 0 ? 'pt-1' : 'pt-2'}`}
                  >
                    {stateHeading(state, t)} · <span className="tabular-nums">{rows.length}</span>
                  </li>
                  {rows.map(row)}
                </Fragment>
              ))
            : listed.map(row)}
        </ul>
        {/* The cap hides rows; a fade says the list goes on until it is scrolled to the end. */}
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
