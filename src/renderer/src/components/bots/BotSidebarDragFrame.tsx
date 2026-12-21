import { FolderMinus } from 'lucide-react'
import type React from 'react'
import { cn } from '@/lib/class-names'
import { ROOT_PROJECT_GROUP_HEADER_BUCKET } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
import type { BotDropGapRow } from './bot-folder-drag-lift'

export function BotNoFolderDropBar({ label }: { label: string }): React.JSX.Element {
  return (
    <div
      data-bot-no-folder=""
      className="sticky bottom-0 z-10 flex h-8 shrink-0 items-center justify-center gap-2 rounded-md border border-dashed border-worktree-sidebar-border bg-worktree-sidebar text-sm text-worktree-sidebar-foreground"
    >
      <FolderMinus className="size-4" />
      {label}
    </div>
  )
}

/** One open slot showing where lifted bot/group rows will land on drop. */
export function BotDropGapItem({ entry }: { entry: BotDropGapRow }): React.JSX.Element {
  return (
    <div
      data-bot-drop-gap=""
      data-bot-drop-gap-folder={entry.gap.folder ?? ''}
      data-bot-drop-gap-relative-to={entry.gap.relativeTo ?? ''}
      data-bot-drop-gap-after={entry.gap.after === undefined ? '' : String(entry.gap.after)}
      className={cn('relative shrink-0', entry.gap.folder && 'pl-3')}
      style={{ height: entry.height }}
    >
      <WorktreeSidebarDropIndicator y={2} className={entry.gap.folder ? 'left-6' : undefined} />
    </div>
  )
}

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
  children
}: {
  id: string
  rowRef?: React.Ref<HTMLDivElement>
  drag: BotSidebarEntryDrag | undefined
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
