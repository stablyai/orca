import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { toast } from 'sonner'
import { useProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/project-group-header-drag'
import { getProjectGroupHeaderDragBucketKey } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { useListMultiSelection } from '@/lib/list-interaction/use-list-multi-selection'
import { callBotRpc } from '@/lib/bot-hosts'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import { reorderBotSidebarFolders } from '../../../../shared/bots/bot-sidebar-folders'
import {
  botSidebarFolderRowId,
  type BotSidebarEntryRow,
  type BotSidebarTreeRow
} from '../../../../shared/bots/bot-sidebar-folder-rows'
import type { getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import type { useBotSidebarFolderRows } from './use-bot-sidebar-folder-rows'
import type { BotSidebarEntryDrag } from './BotSidebarEntry'
import { botErrorMessage } from './bot-presentation'
import { moveBotSidebarEntriesToFolder } from './unfold-bot-sidebar-folders'

type SidebarEntry = ReturnType<typeof getHostKeyedBotSidebarEntries>[number]
type SidebarRow = BotSidebarTreeRow<SidebarEntry>
type FolderRows = ReturnType<typeof useBotSidebarFolderRows<SidebarEntry>>

function getRowKey({ id }: BotSidebarEntryRow<SidebarEntry>): string {
  return id
}

export function useBotSidebarSelection(
  treeRows: readonly SidebarRow[],
  getListScope: () => HTMLElement | null,
  searchOpen: boolean
) {
  const selectableRows = useMemo(
    () =>
      treeRows.filter(
        (row): row is BotSidebarEntryRow<SidebarEntry> =>
          row.kind === 'entry' && row.entry.kind === 'bot'
      ),
    [treeRows]
  )
  const { selectedKeys, clearSelection, selectForContextMenu, updateSelectionForGesture } =
    useListMultiSelection({ items: selectableRows, getKey: getRowKey, getScope: getListScope })
  const selectedEntryKeys = useMemo(() => [...selectedKeys], [selectedKeys])
  useEffect(() => {
    if (searchOpen) {
      clearSelection()
    }
  }, [searchOpen, clearSelection])
  const handleSelectionGesture = useCallback(
    (event: MouseEvent<HTMLElement>, entryKey: string) => {
      const row = selectableRows.find((candidate) => candidate.id === entryKey)
      if (!row) {
        return
      }
      if (updateSelectionForGesture(event, row)) {
        event.preventDefault()
        event.stopPropagation()
      } else if (selectedKeys.size > 0) {
        clearSelection(row)
      }
    },
    [selectableRows, updateSelectionForGesture, clearSelection, selectedKeys.size]
  )
  const handleSelectionContextMenu = useCallback(
    (entryKey: string) => {
      const row = selectableRows.find((candidate) => candidate.id === entryKey)
      if (row) {
        selectForContextMenu(row)
      }
    },
    [selectableRows, selectForContextMenu]
  )
  return {
    selectedEntryKeys,
    multiselectable: selectableRows.length > 1,
    handleSelectionGesture,
    handleSelectionContextMenu
  }
}

function useFolderOrder() {
  const setBotSidebarFolders = useAppStore((state) => state.setBotSidebarFolders)
  const pendingOrder = useRef<Map<string, number> | null>(null)
  return useCallback(
    (rowId: string, tabOrder: number) => {
      if (pendingOrder.current) {
        pendingOrder.current.set(rowId, tabOrder)
        return
      }
      const order = new Map([[rowId, tabOrder]])
      pendingOrder.current = order
      queueMicrotask(() => {
        pendingOrder.current = null
        void setBotSidebarFolders((current) => {
          let folders = current.folders
          const parents = new Set(
            folders
              .filter((folder) => order.has(botSidebarFolderRowId(folder.id)))
              .map((folder) => folder.parentId)
          )
          for (const parentId of parents) {
            const siblings = folders.filter((folder) => folder.parentId === parentId)
            const orderedIds = siblings
              .map((folder, index) => ({
                id: folder.id,
                order: order.get(botSidebarFolderRowId(folder.id)) ?? index
              }))
              .sort((left, right) => left.order - right.order)
              .map(({ id }) => id)
            folders = reorderBotSidebarFolders(folders, parentId, orderedIds)
          }
          return folders === current.folders ? current : { ...current, folders }
        }).catch((error: unknown) => toast.error(botErrorMessage(error)))
      })
    },
    [setBotSidebarFolders]
  )
}

function folderAt(clientX: number, clientY: number): string | null {
  const row = document
    .elementFromPoint(clientX, clientY)
    ?.closest<HTMLElement>('[data-bot-folder-drop-target]')
  return row?.dataset.botFolderDropTarget ?? null
}

export function useBotSidebarDragging({
  entries,
  rows,
  manualOrder,
  searchOpen,
  selectedEntryKeys,
  getListScope
}: {
  entries: readonly SidebarEntry[]
  rows: FolderRows
  manualOrder: boolean
  searchOpen: boolean
  selectedEntryKeys: readonly string[]
  getListScope: () => HTMLElement | null
}) {
  const folderDropRef = useRef(false)
  const [folderDropTargetId, setFolderDropTargetId] = useState<string | null>(null)
  const commitOrder = useCallback(
    (id: string, sidebarOrder: number) => {
      if (!manualOrder || folderDropRef.current) {
        return
      }
      const entry = entries.find((candidate) => candidate.id === id)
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
    [entries, manualOrder]
  )
  const entryDrag = useProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: rows.botIdsByBucket,
    projectGroupById: rows.dragItemById,
    onCommitProjectGroupTabOrder: commitOrder,
    getScrollContainer: getListScope,
    allowSingleItemDrag: true
  })
  const folderDrag = useProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: rows.folderIdsByBucket,
    projectGroupById: rows.folderDragItemById,
    onCommitProjectGroupTabOrder: useFolderOrder(),
    getScrollContainer: getListScope
  })
  const draggingEntryId = entryDrag.state.draggingGroupId
  useEffect(() => {
    if (!draggingEntryId) {
      setFolderDropTargetId(null)
      return
    }
    const onPointerMove = (event: PointerEvent): void => {
      setFolderDropTargetId(folderAt(event.clientX, event.clientY))
    }
    const onPointerUp = (event: PointerEvent): void => {
      const folderId = folderAt(event.clientX, event.clientY)
      setFolderDropTargetId(null)
      if (!folderId) {
        return
      }
      folderDropRef.current = true
      window.setTimeout(() => {
        folderDropRef.current = false
      }, 0)
      const movedKeys = selectedEntryKeys.includes(draggingEntryId)
        ? selectedEntryKeys
        : [draggingEntryId]
      void moveBotSidebarEntriesToFolder(movedKeys, folderId).catch((error: unknown) =>
        toast.error(botErrorMessage(error))
      )
    }
    const onPointerCancel = (): void => setFolderDropTargetId(null)
    window.addEventListener('pointermove', onPointerMove, true)
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerCancel, true)
    return () => {
      window.removeEventListener('pointermove', onPointerMove, true)
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointercancel', onPointerCancel, true)
    }
  }, [draggingEntryId, selectedEntryKeys])

  function entryDragProps(row: SidebarRow, sectionBottom: number | undefined) {
    if (searchOpen || (!manualOrder && !rows.hasFolders) || row.kind !== 'entry') {
      return undefined
    }
    return {
      bucket: getProjectGroupHeaderDragBucketKey({ parentGroupId: row.parentId }),
      index: row.bucketIndex,
      dragging: draggingEntryId === row.id,
      sectionBottom,
      onPointerDown: (event) => entryDrag.onHandlePointerDown(event, row.id)
    } satisfies BotSidebarEntryDrag
  }

  function folderDragProps(row: SidebarRow) {
    if (searchOpen || row.kind !== 'folder') {
      return undefined
    }
    const item = rows.folderDragItemById.get(row.id)
    if (!item) {
      return undefined
    }
    return {
      bucket: getProjectGroupHeaderDragBucketKey(item),
      index: item.tabOrder,
      dragging: folderDrag.state.draggingGroupId === row.id,
      onPointerDown: (event) => folderDrag.onHandlePointerDown(event, row.id)
    } satisfies BotSidebarEntryDrag
  }

  return { entryDrag, folderDrag, folderDropTargetId, entryDragProps, folderDragProps }
}
