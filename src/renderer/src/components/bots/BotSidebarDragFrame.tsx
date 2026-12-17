import type React from 'react'
import { cn } from '@/lib/class-names'
import { ROOT_PROJECT_GROUP_HEADER_BUCKET } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'

/** The Bots section's reorder, which measures each entry, workspaces included, by these attributes. */
export type BotSidebarEntryDrag = {
  index: number
  dragging: boolean
  /** Some bot is dragging, so rows slide to their drop offsets. */
  settling: boolean
  /** How far this row slides to open the drop gap. */
  offset: number
  onPointerDown: (event: React.PointerEvent<HTMLElement>) => void
}

/** One entry of the Bots section's reorder, a bot's or a group's; the drag measures this frame. */
export function BotSidebarDragFrame({
  id,
  rowRef,
  drag,
  indented = false,
  children
}: {
  id: string
  rowRef?: React.Ref<HTMLDivElement>
  drag: BotSidebarEntryDrag | undefined
  indented?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      ref={rowRef}
      className={cn(
        'flex flex-col',
        indented && 'ml-2.5 border-l border-sidebar-border/60 pl-1.5',
        // The floating copy is the affordance, as for a dragged workspace row.
        drag?.dragging && 'pointer-events-none opacity-0'
      )}
      data-bot-sidebar-entry={id}
      data-project-group-header-id={drag ? id : undefined}
      data-project-group-header-index={drag?.index}
      data-project-group-header-bucket={drag ? ROOT_PROJECT_GROUP_HEADER_BUCKET : undefined}
      onPointerDown={drag?.onPointerDown}
    >
      {/* Only the content slides, so the drag keeps measuring the frame where it stands. */}
      <div
        className={cn(
          'flex flex-col',
          drag?.settling && 'transition-transform duration-150 ease-out will-change-transform'
        )}
        style={drag?.offset ? { transform: `translateY(${drag.offset}px)` } : undefined}
      >
        {children}
      </div>
    </div>
  )
}
