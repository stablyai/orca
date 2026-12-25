import React from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { handleRepoHeaderCollapseAffordancePointerDown } from './header-event-guards'

/** Collapse chevron for sidebar section headers; inline beside Pinned or inside trailing actions. */
export function SectionHeaderCollapseAffordance({
  collapsed,
  highlightOnRowHover = false,
  interactive = false,
  label,
  onToggle
}: {
  collapsed: boolean
  highlightOnRowHover?: boolean
  interactive?: boolean
  label?: string
  onToggle: (event: React.MouseEvent<HTMLElement>) => void
}): React.JSX.Element {
  const className = cn(
    'flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/80 transition-[color,background-color,opacity] hover:bg-accent/50 hover:text-foreground',
    highlightOnRowHover && 'group-hover:bg-accent/50 group-hover:text-foreground',
    // Why: inline chevrons (Pinned) hide while expanded until the row is hovered/focused; a collapsed
    // section keeps it visible so users can still tell content is folded away.
    highlightOnRowHover &&
      !collapsed &&
      'can-hover:opacity-0 can-hover:group-hover:opacity-100 can-hover:group-focus-visible:opacity-100'
  )
  const chevron = (
    <ChevronDown
      className={cn(
        'size-3 transition-transform motion-reduce:transition-none',
        collapsed && '-rotate-90'
      )}
    />
  )
  const onPointerDown = handleRepoHeaderCollapseAffordancePointerDown
  const onClick = (event: React.MouseEvent<HTMLElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    onToggle(event)
  }
  if (interactive) {
    return (
      <button
        type="button"
        aria-label={label}
        aria-expanded={!collapsed}
        className={cn(className, 'cursor-pointer')}
        data-repo-header-collapse-affordance=""
        onPointerDown={onPointerDown}
        onClick={onClick}
      >
        {chevron}
      </button>
    )
  }
  return (
    <div
      className={className}
      data-repo-header-collapse-affordance=""
      aria-hidden
      onPointerDown={onPointerDown}
      onClick={onClick}
    >
      {chevron}
    </div>
  )
}
