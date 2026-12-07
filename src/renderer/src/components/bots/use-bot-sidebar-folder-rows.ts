import { useCallback, useEffect, useMemo } from 'react'
import { useAppStore } from '@/store'
import {
  ROOT_PROJECT_GROUP_HEADER_BUCKET,
  type ProjectGroupHeaderDragItem
} from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { arrangeBotSidebarFolderRows } from '../../../../shared/bots/bot-sidebar-folders'

const bucketOf = (folderId: string | null): string =>
  folderId === null ? ROOT_PROJECT_GROUP_HEADER_BUCKET : `parent:${folderId}`

/** The list as folders draw it, and the reorder's buckets: a drag stays inside its folder.
 *  `revealKey` is a row about to be scrolled to, so a folded folder holding it opens. */
export function useBotSidebarFolderRows<E extends { id: string }>(
  entries: readonly E[],
  orderOf: (entry: E) => number | undefined,
  revealKey: string | undefined
) {
  const folders = useAppStore((s) => s.botSidebarFolders)
  const updateFolder = useAppStore((s) => s.updateBotSidebarFolder)
  const rows = useMemo(() => arrangeBotSidebarFolderRows(entries, folders), [entries, folders])
  const foldedAway = folders.find(
    (folder) => folder.collapsed && revealKey !== undefined && folder.botKeys.includes(revealKey)
  )?.id
  useEffect(() => {
    if (foldedAway) {
      updateFolder(foldedAway, { collapsed: false })
    }
  }, [foldedAway, updateFolder])
  const drag = useMemo(() => {
    const folderIdByKey = new Map(
      folders.flatMap((folder) => folder.botKeys.map((key) => [key, folder.id] as const))
    )
    const idsByBucket = new Map<string, string[]>()
    // A bucket's places in the whole list, so reordering a folder keeps the others' saved order.
    const slotsByBucket = new Map<string, number[]>()
    const bucketById = new Map<string, string>()
    const itemById = new Map<string, ProjectGroupHeaderDragItem>(
      // The drag reads a bucket's parent from this map, so each folder is listed too.
      folders.map((folder) => [folder.id, { parentGroupId: null, tabOrder: -1 }])
    )
    entries.forEach((entry, slot) => {
      const folderId = folderIdByKey.get(entry.id) ?? null
      const bucket = bucketOf(folderId)
      const ids = idsByBucket.get(bucket) ?? []
      const slots = slotsByBucket.get(bucket) ?? []
      // An entry never placed takes no order, so the first drop writes one for every entry.
      itemById.set(entry.id, {
        parentGroupId: folderId,
        tabOrder: orderOf(entry) === slot ? ids.length : -1
      })
      bucketById.set(entry.id, bucket)
      idsByBucket.set(bucket, [...ids, entry.id])
      slotsByBucket.set(bucket, [...slots, slot])
    })
    return { idsByBucket, slotsByBucket, bucketById, itemById }
  }, [entries, folders, orderOf])
  const { bucketById, slotsByBucket } = drag
  const sidebarOrderAt = useCallback(
    (id: string, indexInBucket: number) =>
      slotsByBucket.get(bucketById.get(id) ?? '')?.[indexInBucket],
    [bucketById, slotsByBucket]
  )
  return {
    rows,
    folderCount: folders.length,
    idsByBucket: drag.idsByBucket,
    itemById: drag.itemById,
    bucketOf,
    sidebarOrderAt
  }
}
