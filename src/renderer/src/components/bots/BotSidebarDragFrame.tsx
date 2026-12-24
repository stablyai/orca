import React, { createContext, useContext } from 'react'
import { cn } from '@/lib/class-names'
import { ROOT_PROJECT_GROUP_HEADER_BUCKET } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { PINNED_BOTS_BUCKET } from './bot-sidebar-pinned-bucket'
import type { useBotSidebarReorder } from './use-bot-sidebar-reorder'

type ListDrag = Pick<
  ReturnType<typeof useBotSidebarReorder>,
  'state' | 'listDrag' | 'offsets' | 'pinnedCount' | 'onHandlePointerDown'
>

// Keep pointer handlers and moving offsets local to the frame, outside the bot's chats and workers.
export const BotSidebarDragContext = createContext<ListDrag | null>(null)

/** One entry of the Bots section's reorder, a bot's or a group's; the drag measures this frame. */
export function BotSidebarDragFrame({
  id,
  rowRef,
  dragIndex,
  offline,
  children
}: {
  id: string
  rowRef?: React.Ref<HTMLDivElement>
  dragIndex: number | undefined
  offline?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const reorder = useContext(BotSidebarDragContext)
  const drag = dragIndex === undefined ? null : reorder
  const draggingId = drag?.state.draggingGroupId ?? null
  const offset = drag?.offsets?.get(id)
  // Pinned rows drag among themselves, so each part counts its own places.
  const pinnedCount = drag?.pinnedCount ?? 0
  const pinned = dragIndex !== undefined && dragIndex < pinnedCount
  return (
    <div
      ref={rowRef}
      className={cn(
        'flex flex-col',
        // The floating copy is the affordance, as for a dragged workspace row.
        draggingId === id && !drag?.listDrag?.grabbedStays && 'pointer-events-none opacity-0'
      )}
      data-bot-sidebar-entry={id}
      data-project-group-header-id={drag ? id : undefined}
      data-project-group-header-index={
        dragIndex === undefined || pinned ? dragIndex : dragIndex - pinnedCount
      }
      data-project-group-header-bucket={
        drag ? (pinned ? PINNED_BOTS_BUCKET : ROOT_PROJECT_GROUP_HEADER_BUCKET) : undefined
      }
      onPointerDown={drag && !offline ? (event) => drag.onHandlePointerDown(event, id) : undefined}
    >
      {/* Only the content slides, so the drag keeps measuring the frame where it stands. */}
      <div
        className={cn(
          'flex flex-col',
          draggingId !== null && 'transition-transform duration-150 ease-out will-change-transform'
        )}
        style={offset ? { transform: `translateY(${offset}px)` } : undefined}
      >
        {children}
      </div>
    </div>
  )
}
