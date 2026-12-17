import { useMemo, type RefObject } from 'react'
import { useBotSidebarReorder } from './use-bot-sidebar-reorder'
import type { BotSidebarEntryDrag } from './BotSidebarDragFrame'
import type { DesktopBotSidebarDisplayRow } from './use-bot-sidebar-squad-rows'

/** Reorders top-level standalone bots, unlinked group chats, and collapsed squads in Manual sort. */
export function useBotSidebarDrag(
  displayRows: readonly DesktopBotSidebarDisplayRow[],
  listRef: RefObject<HTMLDivElement | null>,
  canReorder: boolean
) {
  const drag = useBotSidebarReorder(displayRows, listRef, canReorder)
  const dragIndexById = useMemo(
    () => new Map(drag.entries.map((row, index) => [row.id, index])),
    [drag.entries]
  )
  const dragForEntry = (id: string): BotSidebarEntryDrag | undefined => {
    const index = dragIndexById.get(id)
    if (index === undefined) {
      return undefined
    }
    return {
      index,
      dragging: drag.state.draggingGroupId === id,
      settling: drag.state.draggingGroupId !== null,
      offset: drag.offsets?.get(id) ?? 0,
      onPointerDown: (event) => drag.onHandlePointerDown(event, id)
    }
  }
  return { drag, dragForEntry }
}
