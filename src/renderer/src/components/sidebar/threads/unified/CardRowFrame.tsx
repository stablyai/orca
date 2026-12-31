import type { DragEventHandler, MouseEventHandler, ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

export type CardRowLayout = 'compact' | 'full'

/** The agent row's own box: state column (empty here), icon, title, time. Without an icon it is a quiet line there.
 *  A `tab` has no state, so its icon starts where the title above it does. */
export function CardRowFrame({
  layout,
  icon,
  title,
  selected,
  unread = false,
  expanded,
  draggable,
  onDragStart,
  onOpen,
  end
}: {
  layout: CardRowLayout | 'tab'
  icon?: ReactNode
  title: string
  selected?: boolean
  unread?: boolean
  expanded?: boolean
  draggable?: boolean
  onDragStart?: DragEventHandler<HTMLDivElement>
  onOpen: MouseEventHandler<HTMLButtonElement>
  end?: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const compact = layout === 'compact'
  const isTab = layout === 'tab'
  return (
    <div className={compact ? 'ms-2 min-w-0' : undefined}>
      <div
        draggable={draggable || undefined}
        onDragStart={onDragStart}
        // Its card is already filled; a second fill inside it would outweigh the whole list.
        data-focused-agent-pane={selected && !isTab ? 'true' : undefined}
        className={cn(
          'group/compact-agent-row worktree-agent-row-hover relative flex min-w-0 cursor-pointer items-center rounded-sm',
          isTab
            ? '-ms-1.5 -me-1 h-5.5 gap-1.5 ps-1.5 pe-2.5 text-2xs leading-none'
            : compact
              ? 'h-6 gap-1 px-1 text-2xs leading-none'
              : '-ml-2 gap-1.5 px-2 py-1 text-2xs leading-snug'
        )}
      >
        <button
          type="button"
          draggable={draggable ? undefined : false}
          aria-label={
            unread
              ? t('workspace.activity.unreadLabel', '{{status}} · Unread', { status: title })
              : title
          }
          aria-expanded={expanded}
          data-earlier-threads-toggle={expanded === undefined ? undefined : ''}
          onClick={onOpen}
          className="absolute inset-0 cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
        />
        {isTab ? null : <span aria-hidden className="size-2.5 shrink-0" />}
        {icon ? (
          <span
            aria-hidden
            className={cn(
              'pointer-events-none inline-flex shrink-0 items-center justify-center text-muted-foreground',
              // As wide as a tab card's icon, so every tab's name starts on one line.
              isTab ? 'size-3.5 p-px' : compact ? 'w-[13px]' : 'w-3.5'
            )}
          >
            {icon}
          </span>
        ) : null}
        <span
          aria-hidden
          className={cn(
            'pointer-events-none min-w-0 flex-1 truncate',
            selected || unread ? 'text-foreground' : 'text-muted-foreground',
            unread && 'font-semibold',
            !icon && 'tabular-nums group-hover/compact-agent-row:text-worktree-sidebar-foreground'
          )}
        >
          {title}
        </span>
        {compact || isTab ? (
          end
        ) : (
          <span className="flex h-5 shrink-0 items-center justify-end">{end}</span>
        )}
      </div>
    </div>
  )
}
