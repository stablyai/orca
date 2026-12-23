import { dropInBotFolders, useBotFolderDrag, type FolderDrag } from './use-bot-folder-drag'
import { dropOutsideWindow } from '@/lib/workspace/ownership/window-drop'
import {
  claimWindowItem,
  currentWindowKey,
  isMainWindow,
  ownerWindowKeyOfWorkspace,
  releaseWindowItem
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  MAIN_WINDOW_KEY,
  type BotWindowClaim
} from '../../../../shared/window-ownership/window-claims'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { startTransition, useCallback, useMemo, useRef, useState } from 'react'
import { settleAllOrThrowFirst } from '../../../../shared/concurrency/map-with-concurrency'
import type React from 'react'
import { toast } from 'sonner'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import {
  ROOT_PROJECT_GROUP_HEADER_BUCKET,
  type ProjectGroupHeaderDragItem
} from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { reorderBotGroups } from '@/lib/bot-group-list'
import {
  isSharedBotHost,
  setSharedBotSidebarOrder
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  captureBotSortSwitchGuard,
  switchBotSortToManualAfterDrop,
  type BotSortSwitchGuard
} from './bot-manual-sort-switch'
import { botErrorMessage } from './bot-presentation'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

type Batch = {
  writes: Promise<unknown>[]
  ranks: Map<string, number>
  groupOrders: Map<ExecutionHostId, Map<string, number>>
}

async function previewBotOrder(
  pending: Batch,
  sortGuard: BotSortSwitchGuard,
  showOrder: (ids: readonly string[]) => void
): Promise<void> {
  try {
    if (sortGuard.shouldSwitch()) {
      showOrder([...pending.ranks].sort((a, b) => a[1] - b[1]).map(([key]) => key))
    }
    await settleAllOrThrowFirst(pending.writes)
    if (sortGuard.shouldSwitch()) {
      switchBotSortToManualAfterDrop()
    }
  } catch (error) {
    toast.error(botErrorMessage(error))
  } finally {
    sortGuard.release()
  }
}

export function useBotSidebarReorder(
  entries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  canReorder: boolean,
  manual: boolean,
  showOrder: (ids: readonly string[]) => void,
  groupedDrag?: FolderDrag
) {
  const botIdsByBucket = useMemo(
    () => new Map([[ROOT_PROJECT_GROUP_HEADER_BUCKET, entries.map(({ id }) => id)]]),
    [entries]
  )
  const folders = groupedDrag?.layout.folders
  const folderDrag = canReorder ? groupedDrag : undefined
  const dragItemById = useMemo(() => {
    const items = new Map<string, ProjectGroupHeaderDragItem>(
      // Outside Manual, emit every entry on a real move so switching to Manual stays in sync even if old slots match.
      entries.map((entry) => [
        entry.id,
        {
          parentGroupId: null,
          tabOrder: manual
            ? ((entry.kind === 'bot' ? entry.bot : entry.group).sidebarOrder ?? -1)
            : -1
        }
      ])
    )
    for (const folder of folders ?? []) {
      items.set(`folder:${folder.id}`, { parentGroupId: null, tabOrder: -1 })
    }
    return items
  }, [entries, folders, manual])
  const draggedIdRef = useRef<string | null>(null)
  const pendingWritesRef = useRef<Batch | null>(null)
  const commitOrder = useCallback(
    (id: string, sidebarOrder: number) => {
      const draggedId = draggedIdRef.current
      if (draggedId) {
        const dragged = entries.find((candidate) => candidate.id === draggedId)
        if (!dragged) {
          return
        }
        const draggedOwner = dragged.kind === 'bot' ? dragged.bot : dragged.group
        const draggedShared = dragged.kind === 'bot' && isSharedBotHost(dragged.bot.hostId)
        if (!draggedShared && readBotHostState(draggedOwner.hostId) !== 'live') {
          return
        }
      }
      const entry = entries.find((candidate) => candidate.id === id)
      if (!entry) {
        return
      }
      const owner = entry.kind === 'bot' ? entry.bot : entry.group
      const isShared = entry.kind === 'bot' && isSharedBotHost(entry.bot.hostId)
      // A disconnected server's rows keep their place; a first drop doesn't write to them.
      if (!isShared && readBotHostState(owner.hostId) !== 'live') {
        return
      }
      if (!pendingWritesRef.current) {
        const pending: Batch = {
          writes: [],
          ranks: new Map(entries.map((entry, i) => [entry.id, i])),
          groupOrders: new Map()
        }
        pendingWritesRef.current = pending
        const sortGuard = captureBotSortSwitchGuard()
        queueMicrotask(() => {
          pendingWritesRef.current = null
          for (const [hostId, orders] of pending.groupOrders) {
            pending.writes.push(reorderBotGroups(hostId, orders))
          }
          startTransition(() => previewBotOrder(pending, sortGuard, showOrder))
        })
      }
      const { writes, ranks, groupOrders } = pendingWritesRef.current
      ranks.set(id, sidebarOrder)
      if (owner.sidebarOrder === sidebarOrder) {
        return
      }
      if (entry.kind === 'group') {
        const orders = groupOrders.get(entry.group.hostId) ?? new Map<string, number>()
        groupOrders.set(entry.group.hostId, orders.set(entry.group.id, sidebarOrder))
        return
      }
      writes.push(
        isShared
          ? setSharedBotSidebarOrder(entry.bot.hostId, sidebarOrder)
          : updateBot(entry.bot, { sidebarOrder })
      )
    },
    [entries, showOrder]
  )
  function outside(event: PointerEvent, id: string) {
    return dropOutsideWindow(event, (target, dropPoint) => {
      const entry = entries.find((candidate) => candidate.id === id)
      if (entry?.kind !== 'bot' || readBotHostState(entry.bot.hostId) !== 'live') {
        return
      }
      const { bot, home } = entry
      const claim: BotWindowClaim = {
        kind: 'bot',
        hostId: bot.hostId,
        homeWorkspaceKey: folderWorkspaceKey(home.id),
        botId: bot.id
      }
      if (ownerWindowKeyOfWorkspace(claim.homeWorkspaceKey, claim.hostId) !== currentWindowKey()) {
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
  }

  const [batch, setBatch] = useState<{ keys: string[]; clearSelection?: () => void }>({ keys: [] })
  const drag = useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: botIdsByBucket,
    projectGroupById: dragItemById,
    onCommitProjectGroupTabOrder:
      canReorder && !folderDrag
        ? (updates) => {
            for (const { groupId, tabOrder } of updates) {
              commitOrder(groupId, tabOrder)
            }
          }
        : () => {},
    onWindowDrop:
      folderDrag || window.api?.ownership?.dropTarget
        ? (event, id) => {
            if (folderDrag) {
              if (
                !id.startsWith('folder:') &&
                window.api?.ownership?.dropTarget &&
                outside(event, id)
              ) {
                return true
              }
              const keys = batch.keys
              if (batch.clearSelection && keys.every((key) => dragItemById.has(key))) {
                dropInBotFolders(
                  event,
                  id,
                  listRef.current,
                  { ...folderDrag, clearSelection: batch.clearSelection },
                  keys,
                  canReorder,
                  manual
                )
              }
              return true
            }
            return outside(event, id)
          }
        : undefined,
    getScrollContainer: () => listRef.current
  })
  useBotFolderDrag(
    listRef,
    folderDrag ? drag.state.draggingGroupId : null,
    drag.sessionRef,
    canReorder
  )
  function onHandlePointerDown(event: React.PointerEvent<HTMLElement>, id: string) {
    const selected = folderDrag?.selectedEntries
    const keys = selected?.some((entry) => entry.id === id)
      ? selected.map((entry) => entry.id)
      : [id]
    const session = drag.onHandlePointerDown(event, id, keys.length, listRef.current)
    if (session) {
      draggedIdRef.current = id
      setBatch({ keys, clearSelection: folderDrag?.clearSelection })
    }
  }
  return {
    state: drag.state,
    isDragArmed: () => drag.sessionRef.current !== null,
    draggedKeys: batch.keys,
    onHandlePointerDown,
    offsets: canReorder && !folderDrag ? drag.state.previewOffsetsById : undefined,
    dropIndicatorY: canReorder ? drag.state.dropIndicatorY : null
  }
}
