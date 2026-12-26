import type { ReactNode } from 'react'
import { cn } from '@/lib/class-names'

const COLUMN_CLASS_NAME =
  'pointer-events-none flex h-6.5 shrink-0 items-center justify-center text-muted-foreground'

/** The box and columns every row of the thread list shares. They are the workspace list's own: the
 *  state sits under the project's icon, the agent under the project's name, then the words. */
export function ThreadRowFrame({
  label,
  title,
  selected = false,
  revealed = false,
  onOpen,
  state,
  mark,
  agent,
  children
}: {
  label: string
  title: string
  selected?: boolean
  /** "Reveal current" just pointed at it. */
  revealed?: boolean
  onOpen: () => void
  /** Undefined leaves a column out; null keeps it, empty. */
  state?: ReactNode
  /** The project, where neither a heading nor a second line names it. */
  mark?: ReactNode
  agent?: ReactNode
  children: ReactNode
}): React.JSX.Element {
  return (
    <div
      data-worktree-card-surface="true"
      data-worktree-card-active={selected ? 'primary' : undefined}
      // The Minimal card's borderless hover and selected fills, whatever card style is chosen.
      data-worktree-card-v2=""
      className={cn(
        'group/compact-agent-row relative ml-1 flex gap-1.5 rounded-lg border border-transparent pr-3.5 pl-1.25',
        !selected && 'worktree-sidebar-card-hover',
        revealed && 'scroll-to-current-workspace-reveal-highlight'
      )}
    >
      <button
        type="button"
        data-thread-target=""
        aria-current={selected || undefined}
        aria-label={label}
        title={title}
        onClick={onOpen}
        className="absolute inset-0 cursor-pointer rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
      />
      {state === undefined ? null : (
        <span aria-hidden className={cn(COLUMN_CLASS_NAME, 'w-4')}>
          {state}
        </span>
      )}
      {mark === undefined ? null : (
        <span aria-hidden className={cn(COLUMN_CLASS_NAME, 'w-4')}>
          {mark}
        </span>
      )}
      {agent === undefined ? null : (
        <span
          aria-hidden
          // First in the row it takes the width of the heading's icon, which keeps titles under the name.
          className={cn(
            COLUMN_CLASS_NAME,
            state === undefined && mark === undefined ? 'w-4' : 'w-3.5'
          )}
        >
          {agent}
        </span>
      )}
      <div className="pointer-events-none min-w-0 flex-1">{children}</div>
    </div>
  )
}
