import { useCallback, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { callBotRpc } from '@/lib/bot-hosts'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import {
  getProjectGroupHeaderDragBucketKey,
  ROOT_PROJECT_GROUP_HEADER_BUCKET,
  type ProjectGroupHeaderDragItem
} from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import type { ProjectGroupDragState } from '@/components/sidebar/worktree-list/drag/project-group-header-drag-contract'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import { isPinnedBotSidebarEntry } from '../../../../shared/bots/bot-sidebar-view'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { BotSidebarEntryDrag } from './BotSidebarEntry'
import { botErrorMessage } from './bot-presentation'

type Entry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>

// Pinned rows drag in a bucket of their own, named by a parent no row is.
const PINNED_BOTS_PARENT = 'bots:pinned'
const PINNED_BOTS_BUCKET = getProjectGroupHeaderDragBucketKey({ parentGroupId: PINNED_BOTS_PARENT })

/** The Bots section's Manual drag, through the project-group header drag, each row's order saved on
 *  its host. Pinned and unpinned rows are two buckets, so a drag never moves a row across the pin;
 *  `entries` come pinned first. */
export function useBotSidebarDrag(
  entries: readonly Entry[],
  getScrollContainer: () => HTMLElement | null
): {
  /** How many rows lead the list pinned. */
  pinnedCount: number
  state: ProjectGroupDragState
  entryDrag: (entry: Entry, index: number) => BotSidebarEntryDrag
} {
  const pinnedCount = useMemo(() => {
    const firstUnpinned = entries.findIndex((entry) => !isPinnedBotSidebarEntry(entry))
    return firstUnpinned === -1 ? entries.length : firstUnpinned
  }, [entries])
  const botIdsByBucket = useMemo(
    () =>
      new Map([
        [PINNED_BOTS_BUCKET, entries.slice(0, pinnedCount).map(({ id }) => id)],
        [ROOT_PROJECT_GROUP_HEADER_BUCKET, entries.slice(pinnedCount).map(({ id }) => id)]
      ]),
    [entries, pinnedCount]
  )
  const dragItemById = useMemo(
    () =>
      new Map<string, ProjectGroupHeaderDragItem>([
        // An entry never placed takes no order, so the first drop writes one for every entry.
        ...entries.map((entry, index): [string, ProjectGroupHeaderDragItem] => [
          entry.id,
          {
            parentGroupId: index < pinnedCount ? PINNED_BOTS_PARENT : null,
            tabOrder: (entry.kind === 'bot' ? entry.bot : entry.group).sidebarOrder ?? -1
          }
        ]),
        // The drag keys a bucket by a parent it knows.
        [PINNED_BOTS_PARENT, { parentGroupId: null, tabOrder: -1 }]
      ]),
    [entries, pinnedCount]
  )
  // Which rows were pinned when the drag began: a pin or unpin landing mid-drag (another device) moves
  // rows between the parts, so that drop writes nothing rather than a part's order into the other.
  const pinnedIds = entries
    .slice(0, pinnedCount)
    .map(({ id }) => id)
    .toSorted()
    .join('\n')
  const pinnedAtDragStart = useRef<string | null>(null)
  const commitOrder = useCallback(
    (id: string, sidebarOrder: number) => {
      if (pinnedAtDragStart.current !== pinnedIds) {
        return
      }
      const entry = entries.find((candidate) => candidate.id === id)
      // A disconnected server's rows keep their place; a first drop doesn't write to them.
      if (
        !entry ||
        readBotHostState((entry.kind === 'bot' ? entry.bot : entry.group).hostId) !== 'live'
      ) {
        return
      }
      const saved =
        entry.kind === 'group'
          ? callBotRpc(entry.group, 'bots.groups.reorder', {
              groupId: entry.group.id,
              sidebarOrder
            })
          : updateBot(entry.bot, { sidebarOrder })
      saved.catch((error: unknown) => toast.error(botErrorMessage(error)))
    },
    [entries, pinnedIds]
  )
  const drag = useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: botIdsByBucket,
    projectGroupById: dragItemById,
    onCommitProjectGroupTabOrder: commitOrder,
    getScrollContainer
  })
  const entryDrag = (entry: Entry, index: number): BotSidebarEntryDrag => {
    const pinned = index < pinnedCount
    return {
      bucket: pinned ? PINNED_BOTS_BUCKET : ROOT_PROJECT_GROUP_HEADER_BUCKET,
      index: pinned ? index : index - pinnedCount,
      dragging: drag.state.draggingGroupId === entry.id,
      settling: drag.state.draggingGroupId !== null,
      offset: drag.state.previewOffsetsById?.get(entry.id) ?? 0,
      onPointerDown: (event) => {
        pinnedAtDragStart.current = pinnedIds
        drag.onHandlePointerDown(event, entry.id)
      }
    }
  }
  return { pinnedCount, state: drag.state, entryDrag }
}
