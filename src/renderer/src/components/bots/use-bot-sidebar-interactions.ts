import { useCallback, useMemo, useRef, type RefObject } from 'react'
import { toast } from 'sonner'
import { useProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/project-group-header-drag'
import { getProjectGroupHeaderDragBucketKey } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { callBotRpc } from '@/lib/bot-hosts'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import { reorderBotSidebarFolders } from '../../../../shared/bots/bot-sidebar-folders'
import { getBotSidebarGroupFoldKey } from '../../../../shared/bots/bot-sidebar-group-parents'
import {
  botSidebarFolderRowId,
  type BotSidebarTreeRow
} from '../../../../shared/bots/bot-sidebar-folder-rows'
import type { getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import type { useBotSidebarFolderRows } from './use-bot-sidebar-folder-rows'
import type { BotSidebarEntryDrag } from './BotSidebarEntry'
import { botErrorMessage, botErrorText } from './bot-presentation'
import { moveBotSidebarEntriesToFolder, unfoldBotSidebarEntry } from './unfold-bot-sidebar-folders'
import {
  canAddSidebarGroupMember,
  canCreateSidebarBotGroup,
  canRemoveSidebarGroupMember,
  changeSidebarGroupMembership
} from './bot-sidebar-group-membership'

type SidebarEntry = ReturnType<typeof getHostKeyedBotSidebarEntries>[number]
type SidebarRow = BotSidebarTreeRow<SidebarEntry>
type FolderRows = ReturnType<typeof useBotSidebarFolderRows<SidebarEntry>>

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

function entryBodyAt(hit: Element, clientY: number): string | undefined {
  const body = hit.closest('[data-bot-sidebar-drop-row]')
  if (!body) {
    return undefined
  }
  const { top, height } = body.getBoundingClientRect()
  const inset = height / 4
  if (clientY < top + inset || clientY > top + height - inset) {
    return undefined
  }
  return body.closest<HTMLElement>('[data-bot-sidebar-entry]')?.dataset.botSidebarEntry
}

export const BOT_SIDEBAR_LEAVE_GROUP_TARGET = 'leave-group'

export function useBotSidebarDragging({
  rows,
  manualOrder,
  searchOpen,
  selectedEntryKeys,
  getListScope,
  leaveTargetRef,
  onCreateGroup
}: {
  rows: FolderRows
  manualOrder: boolean
  searchOpen: boolean
  selectedEntryKeys: readonly string[]
  getListScope: () => HTMLElement | null
  leaveTargetRef: RefObject<HTMLElement | null>
  onCreateGroup: (members: readonly Bot[]) => void
}) {
  const rowById = useMemo(() => new Map(rows.treeRows.map((row) => [row.id, row])), [rows.treeRows])
  const groupAt = (id: string | null) => {
    const row = id === null ? undefined : rowById.get(id)
    return row?.kind === 'entry' && row.entry.kind === 'group' ? row.entry.group : undefined
  }
  const commitOrder = useCallback(
    (id: string, sidebarOrder: number) => {
      const row = rowById.get(id)
      const entry = row?.kind === 'entry' ? row.entry : undefined
      if (
        !manualOrder ||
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
    [rowById, manualOrder]
  )
  const entryDrag = useProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: rows.botIdsByBucket,
    projectGroupById: rows.dragItemById,
    onCommitProjectGroupTabOrder: commitOrder,
    getScrollContainer: getListScope,
    allowSingleItemDrag: true,
    targetDrop: {
      resolve(source, point) {
        const blocked = { id: source.groupId, disabled: true }
        const row = rowById.get(source.groupId)
        const hit = document.elementFromPoint(point.clientX, point.clientY)
        const leavingGroup = hit && leaveTargetRef.current?.contains(hit)
        if (
          searchOpen ||
          !row ||
          row.kind === 'folder' ||
          row.parentId !== source.parentGroupId ||
          !hit ||
          (!leavingGroup && !getListScope()?.contains(hit))
        ) {
          return blocked
        }
        const folderId = hit.closest<HTMLElement>('[data-bot-folder-drop-target]')?.dataset
          .botFolderDropTarget
        if (folderId) {
          return { id: botSidebarFolderRowId(folderId) }
        }
        const sort = manualOrder && row.kind === 'entry' ? null : blocked
        if (row.entry.kind !== 'bot') {
          return sort
        }
        const { bot } = row.entry
        if (leavingGroup) {
          const group = groupAt(source.parentGroupId)
          return group &&
            readBotHostState(group.hostId) === 'live' &&
            canRemoveSidebarGroupMember(group, bot)
            ? { id: BOT_SIDEBAR_LEAVE_GROUP_TARGET }
            : blocked
        }
        const targetId = entryBodyAt(hit, point.clientY)
        const target = targetId ? rowById.get(targetId) : undefined
        if (!target || target.kind === 'folder') {
          return sort
        }
        const owner = target.entry.kind === 'group' ? target.entry.group : target.entry.bot
        if (readBotHostState(bot.hostId) !== 'live' || readBotHostState(owner.hostId) !== 'live') {
          return blocked
        }
        const valid =
          target.entry.kind === 'group'
            ? canAddSidebarGroupMember(target.entry.group, bot)
            : canCreateSidebarBotGroup(bot, target.entry.bot)
        return valid ? { id: target.id } : blocked
      },
      commit(source, targetId) {
        const row = rowById.get(source.groupId)
        if (!row || row.kind === 'folder') {
          return
        }
        const target = rowById.get(targetId)
        if (target?.kind === 'folder') {
          const keys =
            row.kind === 'entry' && selectedEntryKeys.includes(row.entry.id)
              ? selectedEntryKeys
              : [row.entry.id]
          void moveBotSidebarEntriesToFolder(keys, target.folder.id).catch((error: unknown) =>
            toast.error(botErrorMessage(error))
          )
          return
        }
        if (row.entry.kind !== 'bot') {
          return
        }
        const { bot } = row.entry
        if (targetId === BOT_SIDEBAR_LEAVE_GROUP_TARGET) {
          const group = groupAt(source.parentGroupId)
          if (group) {
            void changeSidebarGroupMembership(group, bot, false).catch((error: unknown) =>
              toast.error(botErrorText(error))
            )
          }
        } else if (target?.entry.kind === 'group') {
          const { group } = target.entry
          void changeSidebarGroupMembership(group, bot, true)
            .then(() => unfoldBotSidebarEntry(target.id, [getBotSidebarGroupFoldKey(target.id)]))
            .catch((error: unknown) => toast.error(botErrorText(error)))
        } else if (target?.entry.kind === 'bot') {
          onCreateGroup([target.entry.bot, bot])
        }
      }
    }
  })
  const folderDrag = useProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: rows.folderIdsByBucket,
    projectGroupById: rows.folderDragItemById,
    onCommitProjectGroupTabOrder: useFolderOrder(),
    getScrollContainer: getListScope
  })
  const draggingEntryId = entryDrag.state.draggingGroupId
  const draggingRow = draggingEntryId ? rowById.get(draggingEntryId) : undefined
  const draggingBot =
    draggingRow && draggingRow.kind !== 'folder' && draggingRow.entry.kind === 'bot'
      ? draggingRow.entry.bot
      : undefined
  const sourceGroup =
    draggingBot && draggingRow && draggingRow.kind !== 'folder'
      ? groupAt(draggingRow.parentId)
      : undefined
  const leaveGroup =
    sourceGroup && draggingBot && readBotHostState(sourceGroup.hostId) === 'live'
      ? { name: sourceGroup.name, enabled: canRemoveSidebarGroupMember(sourceGroup, draggingBot) }
      : null

  function entryDragProps(row: SidebarRow, sectionBottom: number | undefined) {
    if (
      searchOpen ||
      row.kind === 'folder' ||
      (row.entry.kind === 'group' && !manualOrder && !rows.hasFolders)
    ) {
      return undefined
    }
    const group = row.entry.kind === 'bot' ? groupAt(row.parentId) : undefined
    const canDrag =
      row.entry.kind === 'group' ||
      readBotHostState(row.entry.bot.hostId) === 'live' ||
      (group && readBotHostState(group.hostId) === 'live')
    return {
      bucket: getProjectGroupHeaderDragBucketKey({ parentGroupId: row.parentId }),
      index: row.kind === 'entry' ? row.bucketIndex : undefined,
      dragging: draggingEntryId === row.id,
      sectionBottom,
      onPointerDown: canDrag ? (event) => entryDrag.onHandlePointerDown(event, row.id) : undefined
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

  return { entryDrag, folderDrag, entryDragProps, folderDragProps, leaveGroup }
}
