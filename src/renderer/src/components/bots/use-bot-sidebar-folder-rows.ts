import { useCallback, useMemo, type RefObject } from 'react'
import { toast } from 'sonner'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import { useShallow } from '@/store/shallow'
import {
  getProjectGroupHeaderDragBucketKey,
  type ProjectGroupHeaderDragItem
} from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import { getBotSidebarFolderGroupKey } from '../../../../shared/bots/bot-sidebar-folders'
import type { getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import { buildBotSidebarFolderRows } from './bot-sidebar-folder-rows'
import { botErrorMessage } from './bot-presentation'

export function useBotSidebarFolderRows(
  entries: Readonly<ReturnType<typeof getHostKeyedBotSidebarEntries>>,
  listRef: RefObject<HTMLDivElement | null>
) {
  const { folders, placements } = useAppStore((s) => s.botSidebarFolders)
  const foldedFolderIds = useAppStore(
    useShallow((s) =>
      folders.filter(({ id }) => s.collapsedGroups.has(getBotSidebarFolderGroupKey(id)))
    )
  )
  const treeRows = useMemo(() => {
    const folded = new Set(foldedFolderIds.map(({ id }) => id))
    return buildBotSidebarFolderRows({
      entries,
      folders,
      folderPlacements: placements,
      isExpanded: (folderId) => !folded.has(folderId)
    })
  }, [entries, folders, placements, foldedFolderIds])

  const visibleEntries = useMemo(
    () => treeRows.flatMap((row) => (row.kind === 'entry' ? [row.entry] : [])),
    [treeRows]
  )
  const { botIdsByBucket, dragItemById } = useMemo(() => {
    const buckets = new Map<string, string[]>()
    const items = new Map<string, ProjectGroupHeaderDragItem>()
    for (const { id } of folders) {
      items.set(id, { parentGroupId: null, tabOrder: 0 })
    }
    for (const row of treeRows) {
      if (row.kind !== 'entry') {
        continue
      }
      const { entry, folderId } = row
      const owner = entry.kind === 'bot' ? entry.bot : entry.group
      const item = { parentGroupId: folderId, tabOrder: owner.sidebarOrder ?? -1 }
      items.set(entry.id, item)
      const bucket = getProjectGroupHeaderDragBucketKey(item)
      const siblings = buckets.get(bucket) ?? []
      siblings.push(entry.id)
      buckets.set(bucket, siblings)
    }
    return { botIdsByBucket: buckets, dragItemById: items }
  }, [folders, treeRows])

  const commitOrder = useCallback(
    (id: string, sidebarOrder: number) => {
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
    [entries]
  )
  const drag = useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: botIdsByBucket,
    projectGroupById: dragItemById,
    onCommitProjectGroupTabOrder: commitOrder,
    getScrollContainer: () => listRef.current
  })
  return { treeRows, visibleEntries, drag, hasFolders: folders.length > 0 }
}
