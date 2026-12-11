import { useCallback, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import {
  ROOT_PROJECT_GROUP_HEADER_BUCKET,
  type ProjectGroupHeaderDragItem
} from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { callBotRpc } from '@/lib/bot-hosts'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import { botSidebarManualDropOrders } from '../../../../shared/bots/bot-sidebar-view'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { botErrorMessage } from './bot-presentation'

type Entry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>

/** The Bots section's Manual drag. Pinned rows list first and don't drag; the rest drag among themselves. */
export function useBotSidebarManualDrag(
  entries: readonly Entry[],
  savedEntries: readonly Entry[],
  getScrollContainer: () => HTMLElement | null
) {
  const pinnedIds = useAppStore((s) => s.botSidebarView.pinnedIds)
  const dragIds = useMemo(
    () => entries.flatMap(({ id }) => (pinnedIds.includes(id) ? [] : [id])),
    [entries, pinnedIds]
  )
  const savedIds = useMemo(() => {
    const shown = new Set(entries.map(({ id }) => id))
    return savedEntries.flatMap(({ id }) => (shown.has(id) ? [id] : []))
  }, [entries, savedEntries])
  // Bots reorder through the project-group header drag: one root bucket, each bot's order saved on its host.
  const botIdsByBucket = useMemo(
    () => new Map([[ROOT_PROJECT_GROUP_HEADER_BUCKET, dragIds]]),
    [dragIds]
  )
  // No order given, so a drop sends every dragged row to commitOrder in one pass.
  const dragItemById = useMemo(
    () =>
      new Map<string, ProjectGroupHeaderDragItem>(
        dragIds.map((id) => [id, { parentGroupId: null, tabOrder: -1 }])
      ),
    [dragIds]
  )
  const dropRef = useRef<(string | undefined)[] | null>(null)
  const commitOrder = useCallback(
    (id: string, index: number) => {
      // Gathered, then saved together once the pass ends, so a drop is saved whole or not at all.
      if (!dropRef.current) {
        const dropped: (string | undefined)[] = []
        dropRef.current = dropped
        queueMicrotask(() => {
          dropRef.current = null
          const byId = new Map(entries.map((entry) => [entry.id, entry]))
          for (const [entryId, sidebarOrder] of botSidebarManualDropOrders(
            savedIds,
            pinnedIds,
            dropped
          ) ?? []) {
            saveSidebarOrder(byId.get(entryId), sidebarOrder)
          }
        })
      }
      dropRef.current[index] = id
    },
    [entries, savedIds, pinnedIds]
  )
  const drag = useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: botIdsByBucket,
    projectGroupById: dragItemById,
    onCommitProjectGroupTabOrder: commitOrder,
    getScrollContainer
  })
  return { drag, pinnedCount: entries.length - dragIds.length }
}

function saveSidebarOrder(entry: Entry | undefined, sidebarOrder: number): void {
  const owner = entry && (entry.kind === 'bot' ? entry.bot : entry.group)
  // A disconnected server's rows keep their place; a first drop doesn't write to them.
  if (!entry || !owner || owner.sidebarOrder === sidebarOrder) {
    return
  }
  if (readBotHostState(owner.hostId) !== 'live') {
    return
  }
  const saved =
    entry.kind === 'group'
      ? callBotRpc(entry.group, 'bots.groups.reorder', { groupId: entry.group.id, sidebarOrder })
      : updateBot(entry.bot, { sidebarOrder })
  saved.catch((error: unknown) => toast.error(botErrorMessage(error)))
}
