import type React from 'react'
import { memo } from 'react'
import { CircleAlert } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatCompactRelativeTime } from '../task-page/split-list/task-split-list-model'
import { priorityBadgeClass, statusDotClass } from '../task-page/split-list/TaskPreviewPane'
import type { NormalizedTaskItem } from '../task-page/split-list/types'
import { externalPullRequestText, QuiboExternalMark } from './QuiboExternalTicket'
import { QuiboHeldTicketMark } from './QuiboHeldTicketMark'
import type { QuiboTaskAttention } from './quibo-task-attention'
import type { QuiboTaskFacts } from './quibo-task-facts'
import { QuiboInternalMark, QuiboTaskAgentsCell, QuiboTaskStageCell } from './QuiboTaskFactsCells'

export const TASK_COLUMNS =
  'grid grid-cols-[minmax(0,1fr)_56px] items-center gap-3 px-4 @lg:grid-cols-[minmax(0,1fr)_88px_132px_56px] @4xl:grid-cols-[minmax(0,1fr)_124px_140px_88px_132px_56px]'
/** The columns a narrow list has no room for. */
export const WIDE_COLUMN = 'hidden @lg:block'
/** Stage and Agents, the first to go. */
export const WIDEST_COLUMN = 'hidden @4xl:block'

export type QuiboTaskButtonProps = {
  item: NormalizedTaskItem
  /** Null when the engine has no ticket for it, undefined when that is not known. */
  facts: QuiboTaskFacts | null | undefined
  attention: QuiboTaskAttention | null
  selected: boolean
  /** The one row Tab reaches; the arrows reach the others. */
  tabbable: boolean
  compact: boolean
  /** The Launch button of a ticket that waits for it. */
  launch: React.ReactNode
  onOpen: (id: string) => void
}

function AttentionMark({ attention }: { attention: QuiboTaskAttention }): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-2xs font-medium text-destructive">
      <CircleAlert className="size-3" aria-hidden />
      {attention === 'person'
        ? t('quibo.shell.tasks.needsYou', 'Needs you')
        : t('quibo.shell.tasks.ciFailed', 'CI failed')}
    </span>
  )
}

function Priority({ value }: { value: string }): React.JSX.Element {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center rounded-full border px-1.5 py-0.5 text-2xs font-medium',
        priorityBadgeClass(value)
      )}
    >
      <span className="truncate">{value}</span>
    </span>
  )
}

const BUTTON =
  'w-full text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'

export const QuiboTaskRow = memo(function QuiboTaskRow({
  item,
  facts,
  attention,
  selected,
  tabbable,
  compact,
  launch,
  onOpen
}: QuiboTaskButtonProps): React.JSX.Element {
  const t = useTranslate()
  const pullRequests = facts?.externalPullRequests
    .map((pullRequest) => externalPullRequestText(pullRequest, t))
    .join(', ')
  return (
    // Rows out of view are not laid out, which keeps several hundred of them fast.
    <div
      data-activity-inbox-key={item.id}
      className={cn(
        'relative [content-visibility:auto]',
        compact ? '[contain-intrinsic-size:auto_31px]' : '[contain-intrinsic-size:auto_41px]'
      )}
    >
      <button
        type="button"
        data-activity-inbox-row-button=""
        data-attention={attention ?? undefined}
        aria-selected={selected}
        tabIndex={tabbable ? 0 : -1}
        onClick={() => onOpen(item.id)}
        className={cn(
          BUTTON,
          TASK_COLUMNS,
          'border-b border-border/35',
          compact ? 'py-1.5 text-xs' : 'py-2.5 text-sm',
          attention && 'shadow-[inset_2px_0_0_var(--destructive)]',
          selected ? 'bg-accent/70' : 'hover:bg-muted/40'
        )}
      >
        <span className={cn('flex min-w-0 items-center gap-2', launch && 'pr-26 @lg:pr-30')}>
          <span className={cn('size-1.5 shrink-0 rounded-full', statusDotClass(item.category))} />
          <span
            className={cn(
              'flex min-w-0 gap-2',
              launch || facts?.internal || facts?.external
                ? 'flex-col items-start gap-1 @2xl:flex-row @2xl:items-center'
                : 'items-center'
            )}
          >
            <span className="max-w-full truncate font-medium text-foreground">{item.title}</span>
            {attention ? <AttentionMark attention={attention} /> : null}
            {pullRequests ? (
              <span
                className="min-w-0 truncate text-2xs text-muted-foreground"
                title={pullRequests}
              >
                {pullRequests}
              </span>
            ) : null}
            {facts?.external ? (
              <span className="flex @4xl:hidden">
                <QuiboExternalMark work={facts.external} withPhase />
              </span>
            ) : null}
            {facts?.waitReason ? (
              <span className="min-w-0 truncate text-2xs text-muted-foreground">
                {facts.waitReason}
              </span>
            ) : null}
            {facts?.internal ? (
              <span className="flex @2xl:order-first">
                <QuiboInternalMark assignedTo={facts.assignedTo} whoClassName="@4xl:hidden" />
              </span>
            ) : null}
            {launch ? (
              <span className={cn('@4xl:hidden', facts?.internal && '@max-2xl:hidden')}>
                <QuiboHeldTicketMark />
              </span>
            ) : null}
          </span>
        </span>
        <span className={cn(WIDEST_COLUMN, 'min-w-0 truncate text-xs text-muted-foreground')}>
          <QuiboTaskStageCell facts={facts} />
        </span>
        <span className={cn(WIDEST_COLUMN, 'min-w-0 truncate text-xs text-muted-foreground')}>
          <QuiboTaskAgentsCell facts={facts} />
        </span>
        <span className={cn(WIDE_COLUMN, 'min-w-0')}>
          {item.priority ? (
            <Priority value={item.priority} />
          ) : (
            <span className="text-2xs text-muted-foreground">—</span>
          )}
        </span>
        <span className={cn(WIDE_COLUMN, 'truncate text-xs text-muted-foreground')}>
          {item.assignees[0] ?? '—'}
        </span>
        <span className="text-right text-2xs text-muted-foreground tabular-nums">
          {formatCompactRelativeTime(item.editedAt)}
        </span>
      </button>
      {/* Over the end of the title column: a button cannot hold another. */}
      {launch ? (
        <div className="absolute inset-y-0 right-21 flex items-center @lg:right-82 @4xl:right-154 @max-lg:[&_button]:w-24">
          {launch}
        </div>
      ) : null}
    </div>
  )
})

export const QuiboTaskCard = memo(function QuiboTaskCard({
  item,
  facts,
  attention,
  selected,
  tabbable,
  compact,
  launch,
  onOpen
}: QuiboTaskButtonProps): React.JSX.Element {
  return (
    <li
      data-activity-inbox-key={item.id}
      className="relative [contain-intrinsic-size:auto_76px] [content-visibility:auto]"
    >
      <button
        type="button"
        data-activity-inbox-row-button=""
        data-attention={attention ?? undefined}
        aria-selected={selected}
        tabIndex={tabbable ? 0 : -1}
        onClick={() => onOpen(item.id)}
        className={cn(
          BUTTON,
          'flex flex-col gap-1.5 rounded-md border bg-card px-2.5 text-sm',
          compact ? 'py-1.5' : 'py-2.5',
          launch && 'pb-11',
          attention ? 'border-destructive/60' : 'border-border',
          selected ? 'bg-accent' : 'hover:bg-accent/50'
        )}
      >
        <span className="line-clamp-2 font-medium text-foreground">{item.title}</span>
        <span
          className={cn(
            'flex w-full min-w-0 items-center gap-2 text-2xs text-muted-foreground',
            (facts?.internal || facts?.external) && 'flex-wrap gap-y-1'
          )}
        >
          {attention ? <AttentionMark attention={attention} /> : null}
          {facts?.internal ? <QuiboInternalMark assignedTo={facts.assignedTo} /> : null}
          {facts?.external ? <QuiboExternalMark work={facts.external} withPhase /> : null}
          {launch ? <QuiboHeldTicketMark /> : null}
          {item.priority ? <Priority value={item.priority} /> : null}
          <span className="truncate">{item.assignees[0]}</span>
          <span className="ml-auto shrink-0 tabular-nums">
            {formatCompactRelativeTime(item.editedAt)}
          </span>
        </span>
      </button>
      {launch ? <div className="absolute bottom-2 left-2.5">{launch}</div> : null}
    </li>
  )
})
