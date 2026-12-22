import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import type { AgentSessionCommandDetailTuple } from '../../../../../../../shared/agent-session/background-tasks/agent-session-command-details'
import {
  workerDockKindLabel,
  workerDockSpokenTitle,
  workerDockStateLabel,
  workerDockSubagentModel
} from './worker-dock-labels'
import { memo, useId, useLayoutEffect, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { WorkerDockRowAction } from './WorkerDockRowAction'
import { WorkerDockRowDetail } from './WorkerDockRowDetail'
import type { WorkerDockExpandedDetail } from './worker-dock-open'
import { WorkerDockGlyph } from './WorkerDockGlyph'
import { workerDockGlyph } from './worker-dock-card-order'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useProgressNoteAge } from '@/lib/orchestration-progress-note-label'
import {
  NativeChatEventIcon,
  type NativeChatEventBadge
} from '../../../messages/events/NativeChatEventRow'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { MiddleEllipsisLabel } from '@/components/new-workspace/run-target/MiddleEllipsisLabel'
import { ActivityRowButton, type ActivityRowButtonProps } from '@/components/bots/ActivityRowButton'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import type { WorkerDockEntry } from '../../../../../../../shared/orchestration/dock/worker-dock'
import type { AgentType } from '../../../../../../../shared/agent-status/contracts/agent-status-types'
import { formatAgentTypeLabel } from '../../../../../../../shared/agent-status/presentation/agent-type-label'
import {
  workerActivityBadgeLabel,
  workerDockActivityBadge
} from '../../../../../../../shared/orchestration/workers/worker-activity-badge'

export type WorkerDockRowView = WorkerDockEntry & {
  retired?: boolean
  providerId?: string
  /** A modern command row's exact child invocation, pinned when its dialog opens. */
  commandDetail?: AgentSessionCommandDetailTuple
  /** The open question a needs-you worker asked: the row's title while it waits. */
  question?: string
}

/** What a row and the pill call the worker: its question while it waits on you, else its title. */
export function workerDockRowTitle(row: WorkerDockRowView): string {
  return (row.state === 'needs-you' && row.question) || row.title || row.name
}

export function workerDockRowSpokenTitle(row: WorkerDockRowView): string {
  return workerDockSpokenTitle(row.kind, workerDockRowTitle(row), row.model)
}

function workerDockBadge(row: WorkerDockRowView | undefined): NativeChatEventBadge | null {
  switch (row && workerDockGlyph(row)) {
    case 'ask':
      return 'needs-input'
    case 'running':
      return 'running'
    case 'failed':
      return 'failed'
    case 'queued':
      return 'queued'
    case 'done':
      return 'done'
    case undefined:
      return null
  }
}

function workerDockAgentLabel(agent: AgentType | null | undefined, t: Translate): string {
  return formatAgentTypeLabel(agent, t('components.native-chat.workerDock.unknownAgent', 'Agent'))
}

function Age({ at, visible }: { at: number | null; visible: boolean }) {
  const locale = useIntlLocale()
  const label = useNowSnapshot(
    30_000,
    (now) => (at === null ? '' : formatUiShortTimeAgo(at, locale, now)),
    visible && at !== null
  )
  return at === null ? null : (
    <span className="tabular-nums" title={new Date(at).toLocaleString(locale)}>
      {label}
    </span>
  )
}

// The dock owns touch activation. Radix cancels touchstart on its default hover trigger.
function PreviewButton(props: ActivityRowButtonProps) {
  return <ActivityRowButton {...props} onTouchStart={undefined} />
}

const PREVIEW_GAP = 12
const VIEWPORT_INSET = 8

function SubagentOpenButton({
  row,
  state,
  ...props
}: ActivityRowButtonProps & {
  row?: WorkerDockRowView
  state?: string
}) {
  const button = useRef<HTMLButtonElement>(null)
  const [card, setCard] = useState<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  const [side, setSide] = useState<'right' | 'top'>('right')
  const [align, setAlign] = useState<'start' | 'end'>('start')
  useLayoutEffect(() => {
    const anchor = button.current
    if (!anchor || !card) {
      return
    }
    const place = () => {
      const rect = anchor.getBoundingClientRect()
      const room = Math.max(rect.left, window.innerWidth - rect.right)
      // Radix flips right to left, but would slide a tall card away from the row's edge.
      const beside = room >= card.offsetWidth + PREVIEW_GAP + VIEWPORT_INSET
      setSide(beside ? 'right' : 'top')
      setAlign(
        beside && rect.top + card.offsetHeight > window.innerHeight - VIEWPORT_INSET
          ? 'end'
          : 'start'
      )
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(card)
    observer.observe(anchor)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [card])
  const model = workerDockSubagentModel(row?.kind, row?.model)
  if (open && !model) {
    setOpen(false)
  }
  return (
    <HoverCard
      openDelay={400}
      closeDelay={80}
      open={open}
      onOpenChange={(next) => setOpen(next && !!model)}
    >
      <HoverCardTrigger asChild>
        <PreviewButton
          {...props}
          ref={button}
          title={
            model ? (
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate">{props.title}</span>
                <span className="flex w-1/2 max-w-36 shrink-0 text-right text-2xs font-normal text-muted-foreground">
                  <MiddleEllipsisLabel text={model} />
                </span>
              </span>
            ) : (
              props.title
            )
          }
          meta={model ? <span className="block min-w-6 text-right">{props.meta}</span> : props.meta}
        />
      </HoverCardTrigger>
      {row && model ? (
        <HoverCardContent
          ref={setCard}
          side={side}
          align={align}
          sideOffset={PREVIEW_GAP}
          collisionPadding={VIEWPORT_INSET}
          variant="row-details"
          className="max-w-[calc(100vw-1rem)]"
        >
          <div className="flex items-baseline justify-between gap-3 border-b border-border pb-2">
            <span className="min-w-0 font-medium">{workerDockRowTitle(row)}</span>
            <span className="shrink-0 text-2xs text-muted-foreground">{state}</span>
          </div>
          <div className="whitespace-pre-wrap pt-2 text-muted-foreground">{model}</div>
        </HoverCardContent>
      ) : null}
    </HoverCard>
  )
}

/** One panel row: status mark, title and age, over a state other than plain running or its note
 *  when it has one; on hover or focus Stop or Clear cover the age. A row whose details have not
 *  arrived yet keeps the same button, so focus on it survives their arrival. */
export const WorkerDockRow = memo(function WorkerDockRow({
  id,
  kind,
  row,
  mixed,
  visible,
  pending,
  expandedDetail,
  onOpen,
  onAction
}: {
  /** The identity's id, for a row whose details are still loading. */
  id?: string
  kind?: string
  row: WorkerDockRowView | undefined
  mixed: boolean
  visible: boolean
  pending: boolean
  expandedDetail?: WorkerDockExpandedDetail | null
  onOpen: (row: WorkerDockRowView, opener: HTMLElement) => void
  onAction: (row: WorkerDockRowView, action: 'stop' | 'clear') => void
}) {
  const t = useTranslate()
  const detailId = useId()
  const [wasExpanded, setWasExpanded] = useState(false)
  if (expandedDetail && !wasExpanded) {
    setWasExpanded(true)
  }
  const rowId = row?.id ?? id ?? ''
  const loading = t('components.native-chat.workerDock.loadingWorker', 'Loading worker…')
  const title = row ? workerDockRowTitle(row) : loading
  const activity = row ? workerDockActivityBadge(row) : null
  const state = activity
    ? workerActivityBadgeLabel(activity, t)
    : row
      ? workerDockStateLabel(t, row.state)
      : ''
  // A remote chat's worker is shown, not driven, here: its label says where to act instead.
  const remote =
    row?.kind === 'worker' && row.ownerActionsAvailable === false
      ? t(
          'components.native-chat.workerDock.remoteOwner',
          'Stop or clear this from the computer it runs on'
        )
      : ''
  const progressNote =
    row &&
    !row.retired &&
    row.state !== 'failed' &&
    row.state !== 'unexpected' &&
    row.state !== 'stopping' &&
    row.progressNote
      ? row.progressNote
      : ''
  const progressAge = useProgressNoteAge(row?.progressUpdatedAt)
  const progress = progressNote ? `${progressNote} ${progressAge}` : ''
  const label = [
    mixed && row ? workerDockKindLabel(t, row.kind) : '',
    row ? workerDockRowSpokenTitle(row) : title,
    row?.kind === 'worker' ? workerDockAgentLabel(row.agent, t) : '',
    state,
    progress,
    remote
  ]
    .filter(Boolean)
    .join(' · ')
  // Line 2 only when it says something the icon and title do not: a state other than plain running,
  // else its note (the label above also says when the note was written).
  const detail = row && row.state !== 'running' ? state : progressNote
  const subagent = (kind ?? row?.kind) === 'agent'
  const OpenButton = subagent ? SubagentOpenButton : ActivityRowButton
  return (
    <div
      data-worker-dock-row={rowId}
      data-worker-dock-state={row?.state ?? 'loading'}
      data-worker-dock-expanded={expandedDetail ? 'true' : undefined}
      className={cn('min-w-0 rounded-md text-foreground', expandedDetail && 'bg-accent/40')}
    >
      <div
        // `isolate` keeps the status mark's z-index (below) inside this row header.
        className="group/worker relative isolate flex min-w-0 rounded-md hover:bg-accent has-focus-visible:bg-accent"
      >
        {/* The open button stretches over the row header, so a press anywhere there opens or toggles it. */}
        <OpenButton
          {...(subagent ? { row, state } : {})}
          data-worker-dock-open={rowId}
          aria-label={label}
          aria-disabled={row ? undefined : true}
          aria-expanded={expandedDetail ? true : wasExpanded ? false : undefined}
          aria-controls={expandedDetail ? detailId : undefined}
          className={cn(
            expandedDetail ? 'pb-1 pt-2' : detail ? 'py-2' : 'py-1.5',
            'after:absolute after:inset-0 after:rounded-md focus-visible:ring-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring'
          )}
          onClick={(event) => {
            if (row) {
              onOpen(row, event.currentTarget)
            }
          }}
          icon={
            // Painted last in the row (above the action's z-10): the running spinner is its own
            // compositor layer, and whatever the row paints after it moves into a separate layer, so
            // the row's hover fill could show in two halves. Decorative: a press reaches the row.
            <span className="pointer-events-none relative z-20 flex h-5 w-3 items-center justify-center">
              {row?.kind === 'worker' ? (
                <NativeChatEventIcon
                  badge={activity ?? workerDockBadge(row)}
                  badgeClassName="group-hover/worker:bg-accent group-focus-within/worker:bg-accent"
                >
                  <AgentTypeIcon agentType={row.agent ?? null} size={14} />
                </NativeChatEventIcon>
              ) : (
                <WorkerDockGlyph glyph={row ? workerDockGlyph(row) : 'queued'} />
              )}
            </span>
          }
          title={
            // A command reads as mono; a loading row is muted.
            <span
              className={cn(
                row?.kind === 'command' && 'font-mono text-xs font-normal',
                !row && 'text-muted-foreground'
              )}
            >
              {title}
            </span>
          }
          meta={
            row && row.changedAt !== null ? <Age at={row.changedAt} visible={visible} /> : undefined
          }
          // Hidden while Stop or Clear shows over it, so a wide age never peeks out beside the action.
          metaClassName={
            pending
              ? 'group-has-[[data-worker-dock-action]]/worker:invisible'
              : 'group-[:hover:has([data-worker-dock-action])]/worker:invisible group-[:focus-within:has([data-worker-dock-action])]/worker:invisible [@media(pointer:coarse)]:group-has-[[data-worker-dock-action]]/worker:invisible'
          }
          detail={
            detail ? (
              <span
                data-worker-dock-detail=""
                className="block truncate text-2xs text-muted-foreground"
              >
                {detail}
              </span>
            ) : undefined
          }
        />
        {/* Over the age on hover or focus, so at rest the title has the row's whole width. At rest it
            is transparent and takes no presses (a press there opens the row), but stays in the
            accessibility tree and the tab order; focus inside the row shows it. */}
        <div
          data-worker-dock-hover=""
          className={cn(
            // Empty (no action applies), it draws nothing, so it never covers the age.
            'pointer-events-none absolute right-1.5 flex items-center gap-1 rounded-[4px] bg-accent pl-1 [&:not(:has(button,svg))]:hidden',
            // Centered on a one-line row, so a touch-sized action stays inside it.
            detail ? 'top-1.5' : 'top-1/2 -translate-y-1/2',
            pending
              ? 'opacity-100 [&>*]:pointer-events-auto'
              : // Takes presses whenever it shows. Hover is not gated on (hover: hover): Linux can report
                // hover: none with a mouse attached, and the action would then be focus-only.
                'opacity-0 group-[:hover]/worker:opacity-100 group-[:hover]/worker:[&>*:not(svg)]:pointer-events-auto group-focus-within/worker:opacity-100 group-focus-within/worker:[&>*:not(svg)]:pointer-events-auto [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:[&>*:not(svg)]:pointer-events-auto'
          )}
        >
          {row && !expandedDetail ? (
            <WorkerDockRowAction row={row} pending={pending} onAction={onAction} />
          ) : null}
        </div>
      </div>
      {expandedDetail && row ? (
        <WorkerDockRowDetail
          id={detailId}
          row={row}
          detail={expandedDetail}
          pending={pending}
          onAction={onAction}
        />
      ) : null}
    </div>
  )
})
