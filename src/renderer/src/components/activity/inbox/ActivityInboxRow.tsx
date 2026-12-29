import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useNow } from '@/lib/window-activity/use-now'
import { cn } from '@/lib/class-names'
import { Checkbox } from '@/components/ui/checkbox'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale } from '@/i18n/use-translate'
import { formatAbsoluteDate } from '../threads/activity-thread-presentation'

export type ActivityInboxRowPick = {
  picked: boolean
  label: string
  /** `range` extends the pick from the last ticked row (shift-click). */
  onToggle: (range: boolean) => void
}

/** A row's bulk-pick checkbox over its avatar; shown while picking or once ticked. */
export function ActivityInboxRowPickBox({
  pick,
  className
}: {
  pick: ActivityInboxRowPick
  className: string
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'absolute inline-flex size-4 items-center justify-center',
        className,
        !pick.picked && 'invisible group-data-[picking=true]/inbox:visible'
      )}
    >
      <Checkbox
        checked={pick.picked}
        aria-label={pick.label}
        data-activity-inbox-pick=""
        onClick={(event) => {
          event.preventDefault()
          pick.onToggle(event.shiftKey)
        }}
      />
    </span>
  )
}

// Seam-straddle offset (-top-3.5 = -14px) plus 2px shadow clearance above the row inside its clip ancestor.
const SEAM_HEADROOM_PX = 16

const VERTICAL_CLIP_VALUES = new Set(['auto', 'scroll', 'hidden', 'clip'])

function findVerticalClipAncestor(element: HTMLElement): HTMLElement | null {
  let current = element.parentElement
  while (current) {
    if (VERTICAL_CLIP_VALUES.has(getComputedStyle(current).overflowY)) {
      return current
    }
    current = current.parentElement
  }
  return null
}

/**
 * One inbox row, for an agent, a bot or an access request: who, when, what they need or did, and where.
 * The checkbox and hover actions sit beside the row's button, never inside it: buttons can't nest.
 */
export function ActivityInboxRow({
  ref,
  rowKey,
  avatar,
  title,
  timestamp,
  line,
  lineInFull = false,
  detail,
  contextIcon,
  context,
  contextEnd,
  badge,
  readState,
  readLabel,
  pick,
  actions,
  isFirst = false,
  selected,
  popupExpanded,
  popupControlsId,
  onOpen
}: {
  ref?: React.Ref<HTMLDivElement>
  /** The entry key; keyboard navigation finds rows by it. */
  rowKey: string
  avatar: React.ReactNode
  title: string
  timestamp?: number
  line: string | null
  /** Never cut the line short. */
  lineInFull?: boolean
  /** Below the row's button, for text with its own links and buttons. */
  detail?: React.ReactNode
  contextIcon: React.ReactNode
  context: React.ReactNode
  /** Sits at the right edge of the context line and never truncates. */
  contextEnd?: React.ReactNode
  /** A short tag by the time, for a row that stays until you act on it, unlike the read-or-clear rest. */
  badge?: string
  /** Unread draws a bold title and full-colour text; read draws title, line and time in one grey, even when
   *  selected. To-dos pass nothing and always draw unread. */
  readState?: 'unread' | 'read'
  /** Read by screen readers with the row; news rows only. */
  readLabel?: string
  /** Present on rows that can be picked for a bulk action; the checkbox takes the avatar's place while picking. */
  pick?: ActivityInboxRowPick
  /** Hover actions (read/unread, clear); straddle the top seam on rows with headroom, else inset over the time. */
  actions?: React.ReactNode
  /** First row in the list: keeps hover actions inset so the pill never clips at the top edge. */
  isFirst?: boolean
  /** The row you have open: drawn like the selected workspace card. */
  selected: boolean
  /** Defined on bot-item rows that open an anchored quick-reply popover instead of switching workspaces. */
  popupExpanded?: boolean
  popupControlsId?: string
  onOpen: (event: React.MouseEvent<HTMLButtonElement>) => void
}): React.JSX.Element {
  const isPopupRow = popupExpanded !== undefined
  const read = readState === 'read'
  const hasActions = actions !== undefined
  const localRowRef = useRef<HTMLDivElement | null>(null)
  const activeFlagsRef = useRef({ hovered: false, focused: false })
  const [active, setActive] = useState(false)
  const [nearViewportTop, setNearViewportTop] = useState(false)
  const insetActions = isFirst || nearViewportTop

  const setRowRef = useCallback(
    (node: HTMLDivElement | null) => {
      localRowRef.current = node
      if (typeof ref === 'function') {
        ref(node)
      } else if (ref) {
        ref.current = node
      }
    },
    [ref]
  )

  const syncViewportHeadroom = useCallback(
    (rowEl: HTMLDivElement): void => {
      if (!hasActions || isFirst) {
        return
      }
      const clipAncestor = findVerticalClipAncestor(rowEl)
      const nextNearTop =
        clipAncestor !== null &&
        rowEl.getBoundingClientRect().top - clipAncestor.getBoundingClientRect().top <
          SEAM_HEADROOM_PX
      setNearViewportTop((current) => (current === nextNearTop ? current : nextNearTop))
    },
    [hasActions, isFirst]
  )

  // Keep placement fresh if the scroller moves while this single row is hovered or focused; zero listeners when idle.
  useEffect(() => {
    if (!active || !hasActions || isFirst) {
      return
    }
    const rowEl = localRowRef.current
    if (!rowEl) {
      return
    }
    const clipAncestor = findVerticalClipAncestor(rowEl)
    if (!clipAncestor) {
      return
    }
    const update = (): void => {
      const nextNearTop =
        rowEl.getBoundingClientRect().top - clipAncestor.getBoundingClientRect().top <
        SEAM_HEADROOM_PX
      setNearViewportTop((current) => (current === nextNearTop ? current : nextNearTop))
    }
    update()
    clipAncestor.addEventListener('scroll', update, { passive: true })
    return () => {
      clipAncestor.removeEventListener('scroll', update)
    }
  }, [active, hasActions, isFirst])

  return (
    <div
      ref={setRowRef}
      role="listitem"
      data-activity-inbox-key={rowKey}
      data-activity-inbox-item-row-controls={isPopupRow ? 'true' : undefined}
      onPointerEnter={
        hasActions && !isFirst
          ? (event) => {
              activeFlagsRef.current.hovered = true
              syncViewportHeadroom(event.currentTarget)
              setActive(true)
            }
          : undefined
      }
      onPointerLeave={
        hasActions && !isFirst
          ? () => {
              activeFlagsRef.current.hovered = false
              if (!activeFlagsRef.current.focused) {
                setActive(false)
              }
            }
          : undefined
      }
      onFocus={
        hasActions && !isFirst
          ? (event) => {
              // Portaled popovers bubble React focus events through the row; ignore focus outside the row DOM.
              if (event.currentTarget.contains(event.target)) {
                activeFlagsRef.current.focused = true
                syncViewportHeadroom(event.currentTarget)
                setActive(true)
              }
            }
          : undefined
      }
      onBlur={
        hasActions && !isFirst
          ? (event) => {
              if (
                event.relatedTarget instanceof Node &&
                event.currentTarget.contains(event.relatedTarget)
              ) {
                return
              }
              activeFlagsRef.current.focused = false
              if (!activeFlagsRef.current.hovered) {
                setActive(false)
              }
            }
          : undefined
      }
      className="group/inbox-row relative pb-0.5"
    >
      <button
        type="button"
        onClick={onOpen}
        aria-current={selected ? 'true' : undefined}
        aria-haspopup={isPopupRow ? 'dialog' : undefined}
        aria-expanded={isPopupRow ? popupExpanded : undefined}
        aria-controls={popupExpanded ? popupControlsId : undefined}
        data-activity-inbox-row-button=""
        data-activity-inbox-item-row={isPopupRow ? 'true' : undefined}
        data-worktree-card-surface="true"
        data-worktree-card-active={selected ? 'primary' : undefined}
        // Why: borderless fill-only selection, independent of the sidebar card style.
        data-worktree-card-v2-active-paint=""
        // Why: no data-worktree-card-selected; the checkbox alone marks a picked row, so Select All
        // doesn't draw the card surface's multi-select rim on every card.
        className="relative flex w-full flex-col gap-1 rounded-lg border border-transparent px-1.5 py-1.5 text-left outline-none worktree-sidebar-card-hover focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <span className="flex min-w-0 items-start gap-1.5">
          <span
            className={cn(
              'mt-0.5 inline-flex size-4 shrink-0 items-center justify-center',
              pick && 'group-data-[picking=true]/inbox:invisible',
              pick?.picked && 'invisible'
            )}
          >
            {avatar}
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-start gap-2">
              <span
                className={cn(
                  'block min-w-0 flex-1 truncate text-[13px] leading-5',
                  read ? 'font-normal text-foreground/70' : 'font-bold text-foreground'
                )}
              >
                {title}
              </span>
              {readLabel ? <span className="sr-only">{readLabel}</span> : null}
              {badge ? (
                <span className="mt-0.5 shrink-0 rounded-sm border border-border px-1 text-[10px] font-medium leading-4 text-muted-foreground">
                  {badge}
                </span>
              ) : null}
              {timestamp === undefined ? null : (
                <RowTime
                  timestamp={timestamp}
                  read={read}
                  coveredOnHover={actions !== undefined && insetActions}
                />
              )}
            </span>
            {line ? (
              <span
                className={cn(
                  'min-w-0 break-words text-[13px] leading-5',
                  !lineInFull && 'line-clamp-2',
                  read ? 'text-foreground/70' : 'text-foreground'
                )}
              >
                {line}
              </span>
            ) : null}
            <span className="flex min-w-0 items-center gap-1.5 pt-0.5 text-[11px] text-muted-foreground">
              <span className="inline-flex shrink-0 items-center">{contextIcon}</span>
              <span className="min-w-0 flex-1 truncate">{context}</span>
              {contextEnd ? (
                <span className="inline-flex shrink-0 items-center">{contextEnd}</span>
              ) : null}
            </span>
          </span>
        </span>
      </button>
      {detail ? <div className="min-w-0 break-words pr-1.5 pb-1.5 pl-7">{detail}</div> : null}
      {pick ? <ActivityInboxRowPickBox pick={pick} className="top-2 left-1.5" /> : null}
      {actions ? (
        <span
          data-activity-inbox-actions-placement={insetActions ? 'inset' : 'seam'}
          className={cn(
            'absolute right-1.5 hidden items-center gap-0.5 rounded-lg border border-border bg-popover p-px shadow-sm group-focus-within/inbox-row:flex group-hover/inbox-row:flex group-data-[picking=true]/inbox:!hidden',
            insetActions ? 'top-1' : '-top-3.5'
          )}
        >
          {actions}
        </span>
      ) : null}
    </div>
  )
}

/** How long until `at`, as compact as row times (`5m`, `3h`, `2d`), on the same 30s clock. */
export function RowTimeLeft({
  at,
  children
}: {
  at: number
  children: (left: string) => React.ReactNode
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const now = useNow(30_000)
  // Under a minute still reads as one: "now" would say it already expired.
  return <>{children(formatUiShortTimeAgo(now, intlLocale, Math.max(at, now + 60_000)))}</>
}

// Plain text, not EventTime's button: the whole row is the button, and buttons can't nest.
export function RowTime({
  timestamp,
  read,
  coveredOnHover
}: {
  timestamp: number
  read: boolean
  coveredOnHover: boolean
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  // Refresh only this leaf, on the same visibility-gated 30s clock as Activity rows.
  const now = useNow(30_000)
  return (
    <time
      dateTime={new Date(timestamp).toISOString()}
      title={formatAbsoluteDate(timestamp, intlLocale)}
      className={cn(
        'shrink-0 whitespace-nowrap py-0.5 text-xs font-medium tabular-nums',
        read ? 'text-foreground/70' : 'text-foreground',
        coveredOnHover &&
          'group-focus-within/inbox-row:invisible group-hover/inbox-row:invisible group-data-[picking=true]/inbox:!visible'
      )}
    >
      {formatUiShortTimeAgo(timestamp, intlLocale, now)}
    </time>
  )
}
