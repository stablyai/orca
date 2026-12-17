import { useMemo, type RefObject } from 'react'
import { toast } from 'sonner'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import { getProjectGroupHeaderDragBucketKey } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { canMoveBotSidebarFolder } from '../../../../shared/bots/bot-sidebar-folders'
import { botSidebarFolderRowId } from '../../../../shared/bots/bot-sidebar-folder-rows'
import { isRowCenter } from './bot-sidebar-drag-geometry'
import { BOT_SIDEBAR_FOLDER_ROOT_TARGET } from './bot-sidebar-drop-targets'
import { botErrorMessage } from './bot-presentation'
import type { BotSidebarEntryDrag } from './BotSidebarDragFrame'
import { useBotSidebarFolderOrder } from './use-bot-sidebar-folder-order'
import type { getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import type { useBotSidebarFolderRows } from './use-bot-sidebar-folder-rows'
import { moveBotSidebarFolderTo } from './unfold-bot-sidebar-folders'

type SidebarEntry = ReturnType<typeof getHostKeyedBotSidebarEntries>[number]
type FolderRows = ReturnType<typeof useBotSidebarFolderRows<SidebarEntry>>
type SidebarRow = FolderRows['treeRows'][number]

export function useBotSidebarFolderDrag({
  rows,
  searchOpen,
  getListScope,
  folderRootTargetRef
}: {
  rows: FolderRows
  searchOpen: boolean
  getListScope: () => HTMLElement | null
  folderRootTargetRef: RefObject<HTMLElement | null>
}) {
  const rowById = useMemo(() => new Map(rows.treeRows.map((row) => [row.id, row])), [rows.treeRows])
  const folderDrag = useFloatingProjectGroupHeaderDrag({
    slideRows: false,
    sidebarProjectGroupHeaderIdsByBucket: rows.folderIdsByBucket,
    projectGroupById: rows.folderDragItemById,
    onCommitProjectGroupTabOrder: useBotSidebarFolderOrder(),
    getScrollContainer: getListScope,
    allowSingleItemDrag: true,
    targetDrop: {
      resolve(source, point) {
        const blocked = { id: source.groupId, disabled: true }
        const row = rowById.get(source.groupId)
        const hit = document.elementFromPoint(point.clientX, point.clientY)
        const overRootTarget = hit !== null && folderRootTargetRef.current?.contains(hit)
        if (
          searchOpen ||
          row?.kind !== 'folder' ||
          rows.folderDragItemById.get(row.id)?.parentGroupId !== source.parentGroupId ||
          !hit ||
          (!overRootTarget && !getListScope()?.contains(hit))
        ) {
          return blocked
        }
        if (overRootTarget) {
          return row.folder.parentId !== null &&
            canMoveBotSidebarFolder(rows.folders, row.folder.id, null)
            ? { id: BOT_SIDEBAR_FOLDER_ROOT_TARGET }
            : blocked
        }
        const body = hit.closest<HTMLElement>('[data-bot-folder-drop-target]')
        const folderId = body?.dataset.botFolderDropTarget
        if (!body || !folderId || !isRowCenter(body, point.clientY)) {
          return null
        }
        return row.folder.parentId !== folderId &&
          canMoveBotSidebarFolder(rows.folders, row.folder.id, folderId)
          ? { id: botSidebarFolderRowId(folderId) }
          : blocked
      },
      commit(source, targetId) {
        const row = rowById.get(source.groupId)
        if (row?.kind !== 'folder') {
          return
        }
        if (targetId === BOT_SIDEBAR_FOLDER_ROOT_TARGET) {
          void moveBotSidebarFolderTo(row.folder.id, null).catch((error: unknown) =>
            toast.error(botErrorMessage(error))
          )
          return
        }
        const target = rowById.get(targetId)
        if (target?.kind === 'folder') {
          void moveBotSidebarFolderTo(row.folder.id, target.folder.id).catch((error: unknown) =>
            toast.error(botErrorMessage(error))
          )
        }
      }
    }
  })
  const draggingFolderRow = folderDrag.state.draggingGroupId
    ? rowById.get(folderDrag.state.draggingGroupId)
    : undefined
  const folderRootTarget =
    draggingFolderRow?.kind === 'folder' && draggingFolderRow.folder.parentId !== null

  function folderDragProps(row: SidebarRow, rowIndex: number, sectionBottom: number | undefined) {
    if (searchOpen || row.kind !== 'folder') {
      return undefined
    }
    const item = rows.folderDragItemById.get(row.id)
    if (!item) {
      return undefined
    }
    const sectionEnd = rows.sectionEndIndices.get(row.id) ?? rowIndex
    const hasDestination =
      row.folder.parentId !== null ||
      rows.treeRows.some(
        (candidate, index) =>
          candidate.kind === 'folder' &&
          candidate.folder.id !== row.folder.parentId &&
          (index < rowIndex || index > sectionEnd)
      )
    if (!hasDestination) {
      return undefined
    }
    return {
      bucket: getProjectGroupHeaderDragBucketKey(item),
      index: item.tabOrder,
      dragging: folderDrag.state.draggingGroupId === row.id,
      sectionBottom,
      onPointerDown: (event) => folderDrag.onHandlePointerDown(event, row.id)
    } satisfies BotSidebarEntryDrag
  }

  return { folderDrag, folderDragProps, folderRootTarget }
}
