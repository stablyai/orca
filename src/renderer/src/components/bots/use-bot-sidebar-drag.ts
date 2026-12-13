import { useCallback, useMemo, type RefObject } from 'react'
import { toast } from 'sonner'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import {
  ROOT_PROJECT_GROUP_HEADER_BUCKET,
  type ProjectGroupHeaderDragItem
} from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import { reorderBotSquad } from '../../../../shared/bots/bot-squads'
import { botErrorMessage } from './bot-presentation'
import type { BotSidebarEntryDrag } from './BotSidebarEntry'
import type { DesktopBotSidebarDisplayRow } from './use-bot-sidebar-squad-rows'

/** Reorders top-level standalone bots, unlinked group chats, and collapsed squads in Manual sort. */
export function useBotSidebarDrag(
  displayRows: readonly DesktopBotSidebarDisplayRow[],
  listRef: RefObject<HTMLDivElement | null>
) {
  const setBotSquads = useAppStore((s) => s.setBotSquads)
  // Expanded squad children stay out of the root bucket so dragging a header never leaves members behind.
  const topLevelDraggableRows = useMemo(
    () => displayRows.filter((row) => row.depth === 0 && (row.kind !== 'squad' || row.folded)),
    [displayRows]
  )
  const dragIndexById = useMemo(
    () => new Map(topLevelDraggableRows.map((row, index) => [row.id, index])),
    [topLevelDraggableRows]
  )
  const botIdsByBucket = useMemo(
    () => new Map([[ROOT_PROJECT_GROUP_HEADER_BUCKET, topLevelDraggableRows.map(({ id }) => id)]]),
    [topLevelDraggableRows]
  )
  const dragItemById = useMemo(
    () =>
      new Map<string, ProjectGroupHeaderDragItem>(
        topLevelDraggableRows.map((row) => [
          row.id,
          {
            parentGroupId: null,
            tabOrder:
              row.kind === 'squad'
                ? (row.squad.sidebarOrder ?? -1)
                : ((row.kind === 'bot' ? row.bot : row.group).sidebarOrder ?? -1)
          }
        ])
      ),
    [topLevelDraggableRows]
  )
  const commitOrder = useCallback(
    (id: string, sidebarOrder: number) => {
      const row = topLevelDraggableRows.find((candidate) => candidate.id === id)
      if (!row) {
        return
      }
      if (row.kind === 'squad') {
        const currentSquads = useAppStore.getState().botSquads
        setBotSquads(reorderBotSquad(currentSquads, row.squad.id, sidebarOrder))
        return
      }
      // A disconnected server's rows keep their place; a first drop doesn't write to them.
      if (readBotHostState((row.kind === 'bot' ? row.bot : row.group).hostId) !== 'live') {
        return
      }
      const saved =
        row.kind === 'group'
          ? callBotRpc(row.group, 'bots.groups.reorder', {
              groupId: row.group.id,
              sidebarOrder
            })
          : updateBot(row.bot, { sidebarOrder })
      saved.catch((error: unknown) => toast.error(botErrorMessage(error)))
    },
    [topLevelDraggableRows, setBotSquads]
  )
  const drag = useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: botIdsByBucket,
    projectGroupById: dragItemById,
    onCommitProjectGroupTabOrder: commitOrder,
    getScrollContainer: () => listRef.current
  })
  const dragForEntry = (id: string): BotSidebarEntryDrag | undefined => {
    const index = dragIndexById.get(id)
    if (index === undefined) {
      return undefined
    }
    return {
      index,
      dragging: drag.state.draggingGroupId === id,
      settling: drag.state.draggingGroupId !== null,
      offset: drag.state.previewOffsetsById?.get(id) ?? 0,
      onPointerDown: (event) => drag.onHandlePointerDown(event, id)
    }
  }
  return { drag, dragForEntry }
}
