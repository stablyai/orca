import type React from 'react'
import { cn } from '@/lib/class-names'

/** The Bots section's reorder, which measures each entry, workspaces included, by these attributes. */
export type BotSidebarEntryDrag = {
  bucket: string
  index?: number
  dragging: boolean
  sectionBottom?: number
  /** Some bot is dragging, so rows slide to their drop offsets. */
  settling?: boolean
  /** How far this row slides to open the drop gap. */
  offset?: number
  onPointerDown?: (event: React.PointerEvent<HTMLElement>) => void
}

/** One entry of the Bots section's reorder, a bot's or a group's; the drag measures this frame. */
export function BotSidebarDragFrame({
  id,
  rowRef,
  drag,
  dropTarget,
  children
}: {
  id: string
  rowRef?: React.Ref<HTMLDivElement>
  drag: BotSidebarEntryDrag | undefined
  dropTarget?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      ref={rowRef}
      className={cn(
        'flex flex-col',
        // The floating copy is the affordance, as for a dragged workspace row.
        drag?.dragging && 'pointer-events-none opacity-0'
      )}
      data-bot-sidebar-entry={id}
      data-bot-sidebar-entry-settling={drag?.settling ? '' : undefined}
      data-project-group-header-id={drag?.index === undefined ? undefined : id}
      data-project-group-header-index={drag?.index}
      data-project-group-header-bucket={drag?.bucket}
      data-project-group-header-section-end={drag?.sectionBottom}
      onPointerDown={drag?.onPointerDown}
    >
      {/* Only the content slides, so the drag keeps measuring the frame where it stands. */}
      <div
        className={cn(
          'flex flex-col',
          drag?.settling &&
            'pointer-events-none [&_*]:pointer-events-none! transition-transform duration-150 ease-out will-change-transform',
          dropTarget &&
            '[&>[data-bot-sidebar-drop-row]]:bg-sidebar-accent [&>[data-bot-sidebar-drop-row]]:ring-1 [&>[data-bot-sidebar-drop-row]]:ring-sidebar-ring [&>[data-bot-sidebar-drop-row]]:ring-inset'
        )}
        style={drag?.offset ? { transform: `translateY(${drag.offset}px)` } : undefined}
      >
        {children}
      </div>
    </div>
  )
}
