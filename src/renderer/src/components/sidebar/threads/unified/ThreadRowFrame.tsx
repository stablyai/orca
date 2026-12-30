import type { DragEventHandler, ReactNode } from 'react'
import { cn } from '@/lib/class-names'

/** `cards` sits among the workspace cards, on their columns; the thread list draws the other two. */
type Layout = 'cards' | 'compact' | 'detailed'

const LAYOUT_CLASS_NAMES: Record<Layout, string> = {
  cards: 'ml-1 pr-3.5 pl-1.25',
  // Both start under a heading's icon and end where its count does.
  compact: 'px-2.25',
  detailed: 'px-2.25 py-1.75'
}

/** The box every row of the thread list shares: one button under its words. */
export function ThreadRowFrame({
  label,
  layout = 'cards',
  selected = false,
  revealed = false,
  dimmed = false,
  lit = false,
  draggable,
  onDragStart,
  onOpen,
  lead,
  children
}: {
  label: string
  layout?: Layout
  selected?: boolean
  /** "Reveal current" just pointed at it. */
  revealed?: boolean
  /** Receding busy row that lifts to full contrast on hover or focus. */
  dimmed?: boolean
  /** Keeps hover contrast while its context menu is open. */
  lit?: boolean
  draggable?: boolean
  onDragStart?: DragEventHandler<HTMLDivElement>
  onOpen: () => void
  /** Under the heading's icon. Undefined leaves the column out; null keeps it, empty. */
  lead?: ReactNode
  children: ReactNode
}): React.JSX.Element {
  return (
    <div
      draggable={draggable || undefined}
      onDragStart={onDragStart}
      data-worktree-card-surface="true"
      data-worktree-card-active={selected ? 'primary' : undefined}
      // The Minimal card's borderless hover and selected fills, whatever card style is chosen.
      data-worktree-card-v2=""
      data-thread-row-card={layout !== 'cards' ? '' : undefined}
      data-thread-row-lit={lit ? '' : undefined}
      className={cn(
        'group/compact-agent-row relative flex gap-1.5 rounded-lg border border-transparent',
        LAYOUT_CLASS_NAMES[layout],
        // In step with the checkmark that shows on hover.
        layout !== 'cards' &&
          'transition-[background-color,border-color,opacity] duration-150 ease-out motion-reduce:transition-none',
        !selected && 'worktree-sidebar-card-hover',
        dimmed &&
          'opacity-95 can-hover:hover:opacity-100 has-[:focus-visible]:opacity-100 group-data-[state=open]/thread-hover:opacity-100',
        revealed && 'scroll-to-current-workspace-reveal-highlight'
      )}
    >
      <button
        type="button"
        data-thread-target=""
        aria-current={selected || undefined}
        aria-label={label}
        onClick={onOpen}
        className="absolute inset-0 cursor-pointer rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
      />
      {lead === undefined ? null : (
        <span
          aria-hidden
          className="pointer-events-none flex h-6.5 w-4 shrink-0 items-center justify-center text-muted-foreground"
        >
          {lead}
        </span>
      )}
      <div className="pointer-events-none min-w-0 flex-1">{children}</div>
    </div>
  )
}
