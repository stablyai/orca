import React from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { handleRepoHeaderCollapseAffordancePointerDown } from './header-event-guards'

/** Collapse chevron for sidebar section headers; inline beside Pinned or inside trailing actions. */
export function SectionHeaderCollapseAffordance({
  collapsed,
  highlightOnRowHover = false,
  besideTitle = false,
  onToggle
}: {
  collapsed: boolean
  highlightOnRowHover?: boolean
  /** Unified sidebar: sits close after the project's name. */
  besideTitle?: boolean
  onToggle: (event: React.MouseEvent<HTMLDivElement>) => void
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/80 transition-[color,background-color,opacity] hover:bg-accent/50 hover:text-foreground',
        // Keeps the chevron closer to the name than the trailing host label while leaving breathing room before the hover fill.
        besideTitle && '-ml-1 border-2 border-transparent bg-clip-padding',
        highlightOnRowHover && 'group-hover:bg-accent/50 group-hover:text-foreground',
        // Why: inline chevrons (Pinned) hide while expanded until the row is hovered/focused; a collapsed
        // section keeps it visible so users can still tell content is folded away.
        highlightOnRowHover &&
          !collapsed &&
          'can-hover:opacity-0 can-hover:group-hover:opacity-100 can-hover:group-focus-visible:opacity-100'
      )}
      data-repo-header-collapse-affordance=""
      aria-hidden
      onPointerDown={handleRepoHeaderCollapseAffordancePointerDown}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onToggle(event)
      }}
    >
      <ChevronDown
        className={cn(
          'size-3 transition-transform motion-reduce:transition-none',
          collapsed && '-rotate-90'
        )}
      />
    </div>
  )
}
