import React from 'react'
import { useNow } from '@/lib/window-activity/use-now'
import { cn } from '@/lib/class-names'
import { Checkbox } from '@/components/ui/checkbox'
import { formatShortTimeAgo } from '../../../../../shared/time-format/short-time-ago'
import { useIntlLocale } from '@/i18n/use-translate'
import { formatAbsoluteDate } from '../threads/activity-thread-presentation'

export type ActivityInboxRowPick = {
  picked: boolean
  label: string
  /** `range` extends the pick from the last ticked row (shift-click). */
  onToggle: (range: boolean) => void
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
  contextIcon,
  context,
  badge,
  readState,
  pick,
  actions,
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
  contextIcon: React.ReactNode
  context: React.ReactNode
  /** A short tag by the time, for a row that stays until you act on it, unlike the read-or-clear rest. */
  badge?: string
  /** News draws unread (dot, bold) or read (dimmed); to-dos pass nothing and always draw at full weight. */
  readState?: 'unread' | 'read'
  /** Present on rows that can be picked for a bulk action; the checkbox takes the avatar's place on hover. */
  pick?: ActivityInboxRowPick
  /** Hover actions (read/unread, clear); they cover the time while shown. */
  actions?: React.ReactNode
  /** The row you have open: drawn like the selected workspace card. */
  selected: boolean
  /** Defined on bot-item rows that open an anchored quick-reply popover instead of switching workspaces. */
  popupExpanded?: boolean
  popupControlsId?: string
  onOpen: (event: React.MouseEvent<HTMLButtonElement>) => void
}): React.JSX.Element {
  const isPopupRow = popupExpanded !== undefined
  const read = readState === 'read'
  return (
    <div
      ref={ref}
      role="listitem"
      data-activity-inbox-key={rowKey}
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
        data-worktree-card-selected={pick?.picked ? 'true' : undefined}
        className="relative flex w-full flex-col gap-1 rounded-lg border border-transparent px-1.5 py-1.5 text-left outline-none worktree-sidebar-card-hover focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {readState === 'unread' ? (
          <span
            aria-hidden
            className="pointer-events-none absolute top-[13px] left-0 size-1.5 rounded-full bg-unread"
          />
        ) : null}
        <span className="flex min-w-0 items-start gap-1.5">
          <span
            className={cn(
              'mt-0.5 inline-flex size-4 shrink-0 items-center justify-center',
              read && 'opacity-60',
              pick && 'group-hover/inbox-row:invisible group-data-[picking=true]/inbox:invisible',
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
                  read ? 'font-medium text-foreground/70' : 'font-semibold text-foreground'
                )}
              >
                {title}
              </span>
              {badge ? (
                <span className="mt-0.5 shrink-0 rounded-sm border border-border px-1 text-[10px] font-medium leading-4 text-muted-foreground">
                  {badge}
                </span>
              ) : null}
              {timestamp === undefined ? null : (
                <RowTime timestamp={timestamp} coveredOnHover={actions !== undefined} />
              )}
            </span>
            {line ? (
              <span
                className={cn(
                  'line-clamp-2 min-w-0 break-words text-[13px] leading-5',
                  read ? 'text-muted-foreground' : 'text-foreground/80'
                )}
              >
                {line}
              </span>
            ) : null}
            <span
              className={cn(
                'flex min-w-0 items-center gap-1.5 pt-0.5 text-[11px]',
                read ? 'text-muted-foreground/80' : 'text-muted-foreground'
              )}
            >
              <span className="inline-flex shrink-0 items-center">{contextIcon}</span>
              <span className="truncate">{context}</span>
            </span>
          </span>
        </span>
      </button>
      {pick ? (
        <span
          className={cn(
            'absolute top-2 left-1.5 inline-flex size-4 items-center justify-center',
            !pick.picked &&
              'invisible group-hover/inbox-row:visible group-data-[picking=true]/inbox:visible'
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
      ) : null}
      {actions ? (
        <span className="absolute top-1 right-1.5 hidden items-center gap-0.5 rounded-md border border-border bg-popover p-0.5 shadow-xs group-focus-within/inbox-row:flex group-hover/inbox-row:flex group-data-[picking=true]/inbox:!hidden">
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
  const now = useNow(30_000)
  // Under a minute still reads as one: "now" would say it already expired.
  return <>{children(formatShortTimeAgo(now, Math.max(at, now + 60_000)))}</>
}

// Plain text, not EventTime's button: the whole row is the button, and buttons can't nest.
function RowTime({
  timestamp,
  coveredOnHover
}: {
  timestamp: number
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
        'shrink-0 whitespace-nowrap py-0.5 text-xs font-medium tabular-nums text-foreground/60',
        coveredOnHover &&
          'group-focus-within/inbox-row:invisible group-hover/inbox-row:invisible group-data-[picking=true]/inbox:!visible'
      )}
    >
      {formatShortTimeAgo(timestamp, now)}
    </time>
  )
}
