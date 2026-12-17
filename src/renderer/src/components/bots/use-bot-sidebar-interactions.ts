import { useCallback, useMemo, type RefObject } from 'react'
import { toast } from 'sonner'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import { getProjectGroupHeaderDragBucketKey } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { callBotRpc } from '@/lib/bot-hosts'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { dropOutsideWindow } from '@/lib/workspace/ownership/window-drop'
import {
  claimWindowItem,
  currentWindowKey,
  isMainWindow,
  ownerWindowKeyOfWorkspace,
  releaseWindowItem
} from '@/lib/workspace/ownership/window-ownership-client'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  botSidebarFolderRowId,
  type BotSidebarTreeRow
} from '../../../../shared/bots/bot-sidebar-folder-rows'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  MAIN_WINDOW_KEY,
  type BotWindowClaim
} from '../../../../shared/window-ownership/window-claims'
import type { getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import type { useBotSidebarFolderRows } from './use-bot-sidebar-folder-rows'
import type { BotSidebarEntryDrag } from './BotSidebarDragFrame'
import { botErrorMessage } from './bot-presentation'
import { entryBodyAt } from './bot-sidebar-drag-geometry'
import {
  canAddSidebarGroupMember,
  canCreateSidebarBotGroup,
  canRemoveSidebarGroupMember
} from './bot-sidebar-group-membership'
import { BOT_SIDEBAR_LEAVE_GROUP_TARGET, botSidebarDropAction } from './bot-sidebar-drop-targets'
import { botSidebarDropTargetKind, commitBotSidebarDrop } from './bot-sidebar-drop-actions'
import { useBotSidebarFolderDrag } from './use-bot-sidebar-folder-drag'

type SidebarEntry = ReturnType<typeof getHostKeyedBotSidebarEntries>[number]
type SidebarRow = BotSidebarTreeRow<SidebarEntry>
type FolderRows = ReturnType<typeof useBotSidebarFolderRows<SidebarEntry>>

export function useBotSidebarDragging({
  rows,
  manualOrder,
  searchOpen,
  selectedEntryKeys,
  getListScope,
  leaveTargetRef,
  folderRootTargetRef,
  onCreateGroup,
  onRemoveLink
}: {
  rows: FolderRows
  manualOrder: boolean
  searchOpen: boolean
  selectedEntryKeys: readonly string[]
  getListScope: () => HTMLElement | null
  leaveTargetRef: RefObject<HTMLElement | null>
  folderRootTargetRef: RefObject<HTMLElement | null>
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
  const slideRows = manualOrder && !rows.hasFolders && rows.treeRows.every((row) => row.depth === 0)
  const entryDrag = useFloatingProjectGroupHeaderDrag({
    slideRows,
    sidebarProjectGroupHeaderIdsByBucket: rows.botIdsByBucket,
    projectGroupById: rows.dragItemById,
    onCommitProjectGroupTabOrder: commitOrder,
    getScrollContainer: getListScope,
    allowSingleItemDrag: true,
    onWindowDrop: window.api?.ownership?.dropTarget
      ? (event, id) =>
          dropOutsideWindow(event, (target, dropPoint) => {
            const row = rowById.get(id)
            if (
              row?.kind !== 'entry' ||
              row.entry.kind !== 'bot' ||
              readBotHostState(row.entry.bot.hostId) !== 'live'
            ) {
              return
            }
            const { bot, home } = row.entry
            const claim: BotWindowClaim = {
              kind: 'bot',
              hostId: bot.hostId,
              homeWorkspaceKey: folderWorkspaceKey(home.id),
              botId: bot.id
            }
            if (
              ownerWindowKeyOfWorkspace(claim.homeWorkspaceKey, claim.hostId) !== currentWindowKey()
            ) {
              return
            }
            if (target === null && isMainWindow()) {
              return claimWindowItem(claim, 'new-window', { dropPoint })
            }
            if (target === MAIN_WINDOW_KEY && !isMainWindow()) {
              return releaseWindowItem(currentWindowKey(), claim)
            }
            return undefined
          })
      : undefined,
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
  const { folderDrag, folderDragProps, folderRootTarget } = useBotSidebarFolderDrag({
    rows,
    searchOpen,
    getListScope,
    folderRootTargetRef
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
      settling: slideRows && draggingEntryId !== null,
      offset: entryDrag.state.previewOffsetsById?.get(row.id),
      onPointerDown: canDrag ? (event) => entryDrag.onHandlePointerDown(event, row.id) : undefined
    } satisfies BotSidebarEntryDrag
  }

  return {
    entryDrag,
    folderDrag,
    entryDragProps,
    folderDragProps,
    leaveGroup,
    folderRootTarget
  }
}
