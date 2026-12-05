import React from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { handleRepoHeaderCollapseAffordancePointerDown } from './header-event-guards'

/** Collapse chevron for sidebar section headers; inline beside Pinned or inside trailing actions. */
export function SectionHeaderCollapseAffordance({
  collapsed,
  highlightOnRowHover = false,
  onToggle
}: {
  collapsed: boolean
  highlightOnRowHover?: boolean
  onToggle: (event: React.MouseEvent<HTMLDivElement>) => void
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground',
        highlightOnRowHover && 'group-hover:bg-accent/70 group-hover:text-foreground'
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
          'size-3.5 transition-transform motion-reduce:transition-none',
          collapsed && '-rotate-90'
        )}
      />
    </div>
  )
}
