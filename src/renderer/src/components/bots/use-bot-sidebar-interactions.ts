import { useCallback, useMemo, type RefObject } from 'react'
import { toast } from 'sonner'
import { useProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/project-group-header-drag'
import { getProjectGroupHeaderDragBucketKey } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { callBotRpc } from '@/lib/bot-hosts'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { canMoveBotSidebarFolder } from '../../../../shared/bots/bot-sidebar-folders'
import {
  botSidebarFolderRowId,
  type BotSidebarTreeRow
} from '../../../../shared/bots/bot-sidebar-folder-rows'
import type { getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import type { useBotSidebarFolderRows } from './use-bot-sidebar-folder-rows'
import type { BotSidebarEntryDrag } from './BotSidebarEntry'
import { botErrorMessage } from './bot-presentation'
import {
  canAddSidebarGroupMember,
  canCreateSidebarBotGroup,
  canRemoveSidebarGroupMember
} from './bot-sidebar-group-membership'
import { BOT_SIDEBAR_LEAVE_GROUP_TARGET, botSidebarDropAction } from './bot-sidebar-drop-targets'
import { botSidebarDropTargetKind, commitBotSidebarDrop } from './bot-sidebar-drop-actions'
import { useBotSidebarFolderOrder } from './use-bot-sidebar-folder-order'
import { moveBotSidebarFolderTo } from './unfold-bot-sidebar-folders'

type SidebarEntry = ReturnType<typeof getHostKeyedBotSidebarEntries>[number]
type SidebarRow = BotSidebarTreeRow<SidebarEntry>
type FolderRows = ReturnType<typeof useBotSidebarFolderRows<SidebarEntry>>

function isRowCenter(body: Element, clientY: number): boolean {
  const { top, height } = body.getBoundingClientRect()
  const inset = height / 4
  return clientY >= top + inset && clientY <= top + height - inset
}

function entryBodyAt(hit: Element, clientY: number): string | undefined {
  const body = hit.closest('[data-bot-sidebar-drop-row]')
  if (!body || !isRowCenter(body, clientY)) {
    return undefined
  }
  return body.closest<HTMLElement>('[data-bot-sidebar-entry]')?.dataset.botSidebarEntry
}

export function useBotSidebarDragging({
  rows,
  manualOrder,
  searchOpen,
  selectedEntryKeys,
  getListScope,
  leaveTargetRef,
  onCreateGroup,
  onRemoveLink
}: {
  rows: FolderRows
  manualOrder: boolean
  searchOpen: boolean
  selectedEntryKeys: readonly string[]
  getListScope: () => HTMLElement | null
  leaveTargetRef: RefObject<HTMLElement | null>
  onCreateGroup: (members: readonly Bot[]) => void
  onRemoveLink: (group: BotGroup, bot: Bot) => void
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
        const targetId = leavingGroup || folderId ? null : entryBodyAt(hit, point.clientY)
        const target = targetId ? rowById.get(targetId) : undefined
        const targetKind = botSidebarDropTargetKind(Boolean(leavingGroup), folderId, target)
        const action = botSidebarDropAction(
          {
            kind: row.kind,
            entryKind: row.entry.kind,
            underGroup: groupAt(source.parentGroupId) !== undefined
          },
          targetKind
        )
        switch (action) {
          case 'move-to-folder':
            return folderId ? { id: botSidebarFolderRowId(folderId) } : blocked
          case 'remove-from-group': {
            if (row.entry.kind !== 'bot') {
              return blocked
            }
            const group = groupAt(source.parentGroupId)
            return group &&
              readBotHostState(group.hostId) === 'live' &&
              canRemoveSidebarGroupMember(group, row.entry.bot)
              ? { id: BOT_SIDEBAR_LEAVE_GROUP_TARGET }
              : blocked
          }
          case 'add-to-group': {
            if (
              row.entry.kind !== 'bot' ||
              !target ||
              target.kind === 'folder' ||
              target.entry.kind !== 'group'
            ) {
              return blocked
            }
            const { group } = target.entry
            return readBotHostState(row.entry.bot.hostId) === 'live' &&
              readBotHostState(group.hostId) === 'live' &&
              canAddSidebarGroupMember(group, row.entry.bot)
              ? { id: target.id }
              : blocked
          }
          case 'create-group': {
            if (
              row.entry.kind !== 'bot' ||
              !target ||
              target.kind === 'folder' ||
              target.entry.kind !== 'bot'
            ) {
              return blocked
            }
            return readBotHostState(row.entry.bot.hostId) === 'live' &&
              readBotHostState(target.entry.bot.hostId) === 'live' &&
              canCreateSidebarBotGroup(row.entry.bot, target.entry.bot)
              ? { id: target.id }
              : blocked
          }
          case 'reorder':
            return manualOrder && row.kind === 'entry' ? null : blocked
          case 'blocked':
            return blocked
        }
      },
      commit(source, targetId) {
        const row = rowById.get(source.groupId)
        if (!row || row.kind === 'folder') {
          return
        }
        const target = rowById.get(targetId)
        commitBotSidebarDrop({
          row,
          target,
          targetId,
          sourceParentGroupId: source.parentGroupId ?? null,
          sourceGroup: groupAt(source.parentGroupId),
          selectedEntryKeys,
          onCreateGroup,
          onRemoveLink
        })
      }
    }
  })
  const folderDrag = useProjectGroupHeaderDrag({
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
        if (
          searchOpen ||
          row?.kind !== 'folder' ||
          rows.folderDragItemById.get(row.id)?.parentGroupId !== source.parentGroupId ||
          !hit ||
          !getListScope()?.contains(hit)
        ) {
          return blocked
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
        const target = rowById.get(targetId)
        if (row?.kind === 'folder' && target?.kind === 'folder') {
          void moveBotSidebarFolderTo(row.folder.id, target.folder.id).catch((error: unknown) =>
            toast.error(botErrorMessage(error))
          )
        }
      }
    }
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

  function folderDragProps(row: SidebarRow, rowIndex: number, sectionBottom: number | undefined) {
    if (searchOpen || row.kind !== 'folder') {
      return undefined
    }
    const item = rows.folderDragItemById.get(row.id)
    if (!item) {
      return undefined
    }
    const sectionEnd = rows.sectionEndIndices.get(row.id) ?? rowIndex
    const hasDestination = rows.treeRows.some(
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

  return { entryDrag, folderDrag, entryDragProps, folderDragProps, leaveGroup }
}
