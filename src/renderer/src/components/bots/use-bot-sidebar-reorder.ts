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
import { callBotRpc } from '@/lib/bot-hosts'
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
import { PINNED_BOTS_BUCKET, PINNED_BOTS_PARENT } from './bot-sidebar-pinned-bucket'
import type { BotSidebarEntryDrag } from './BotSidebarDragFrame'
import { isPinnedBotSidebarEntry } from '../../../../shared/bots/bot-sidebar-view'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

type Batch = { writes: Promise<unknown>[]; ranks: Map<string, number> }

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

/** The Bots section's drag. Pinned and unpinned rows are two buckets, so a drag never moves a row
 *  across the pin; `entries` come pinned first. */
export function useBotSidebarReorder(
  entries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  canReorder: boolean,
  manual: boolean,
  showOrder: (ids: readonly string[]) => void,
  groupedDrag?: FolderDrag
) {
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
  const folders = groupedDrag?.layout.folders
  const folderDrag = canReorder ? groupedDrag : undefined
  const dragItemById = useMemo(() => {
    const items = new Map<string, ProjectGroupHeaderDragItem>(
      // Outside Manual, emit every entry on a real move so switching to Manual stays in sync even if old slots match.
      entries.map((entry, index) => [
        entry.id,
        {
          parentGroupId: index < pinnedCount ? PINNED_BOTS_PARENT : null,
          tabOrder: manual
            ? ((entry.kind === 'bot' ? entry.bot : entry.group).sidebarOrder ?? -1)
            : -1
        }
      ])
    )
    // The drag keys a bucket by a parent it knows.
    items.set(PINNED_BOTS_PARENT, { parentGroupId: null, tabOrder: -1 })
    for (const folder of folders ?? []) {
      items.set(`folder:${folder.id}`, { parentGroupId: null, tabOrder: -1 })
    }
    return items
  }, [entries, folders, manual, pinnedCount])
  // Which rows were pinned when the drag began: a pin or unpin landing mid-drag (another device) moves
  // rows between the parts, so that drop writes nothing rather than a part's order into the other.
  const pinnedIds = entries
    .slice(0, pinnedCount)
    .map(({ id }) => id)
    .toSorted()
    .join('\n')
  const pinnedAtDragStart = useRef<string | null>(null)
  const isPinnedId = (id: string): boolean =>
    entries.slice(0, pinnedCount).some((entry) => entry.id === id)
  const draggedIdRef = useRef<string | null>(null)
  const pendingWritesRef = useRef<Batch | null>(null)
  const commitOrder = useCallback(
    (id: string, sidebarOrder: number) => {
      if (pinnedAtDragStart.current !== pinnedIds) {
        return
      }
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
      // A disconnected server's rows keep their place; a first drop doesn't write to them.
      const writable = (target: BotSidebarSelectionEntry): boolean => {
        const hostId = (target.kind === 'bot' ? target.bot : target.group).hostId
        return (
          (target.kind === 'bot' && isSharedBotHost(target.bot.hostId)) ||
          readBotHostState(hostId) === 'live'
        )
      }
      if (!writable(entry)) {
        return
      }
      const write = (target: BotSidebarSelectionEntry, order: number): Promise<unknown> | null => {
        const owner = target.kind === 'bot' ? target.bot : target.group
        const isShared = target.kind === 'bot' && isSharedBotHost(target.bot.hostId)
        if (!writable(target) || owner.sidebarOrder === order) {
          return null
        }
        if (isShared) {
          return setSharedBotSidebarOrder(owner.hostId, order)
        }
        return target.kind === 'group'
          ? callBotRpc(target.group, 'bots.groups.reorder', {
              groupId: target.group.id,
              sidebarOrder: order
            })
          : updateBot(target.bot, { sidebarOrder: order })
      }
      if (!pendingWritesRef.current) {
        const pending: Batch = {
          writes: [],
          ranks: new Map(entries.map((entry, i) => [entry.id, i]))
        }
        pendingWritesRef.current = pending
        const sortGuard = captureBotSortSwitchGuard()
        queueMicrotask(() => {
          pendingWritesRef.current = null
          startTransition(() => previewBotOrder(pending, sortGuard, showOrder))
        })
        if (!manual && !folderDrag) {
          // The drop switches to Manual, where the part not dragged would fall back to its old order.
          const pinnedDragged = entries
            .slice(0, pinnedCount)
            .some(({ id: key }) => key === draggedId)
          const rest = pinnedDragged ? entries.slice(pinnedCount) : entries.slice(0, pinnedCount)
          rest.forEach((other, index) => {
            const saved = write(other, index)
            if (saved) {
              pending.writes.push(saved)
            }
          })
        }
      }
      const { writes, ranks } = pendingWritesRef.current
      // Each part counts from 0, so the unpinned part's preview ranks sit after the pinned part's.
      ranks.set(
        id,
        sidebarOrder + (entries.slice(0, pinnedCount).some((e) => e.id === id) ? 0 : pinnedCount)
      )
      const saved = write(entry, sidebarOrder)
      if (saved) {
        writes.push(saved)
      }
    },
    [entries, folderDrag, manual, pinnedCount, pinnedIds, showOrder]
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
    // Folders file unpinned rows on this device; pinned rows sit outside them and keep the host order.
    onCommitProjectGroupTabOrder: (updates) => {
      for (const { groupId, tabOrder } of updates) {
        if (canReorder && (!folderDrag || isPinnedId(groupId))) {
          commitOrder(groupId, tabOrder)
        }
      }
    },
    onWindowDrop:
      folderDrag || window.api?.ownership?.dropTarget
        ? (event, id) => {
            if (folderDrag && isPinnedId(id)) {
              return window.api?.ownership?.dropTarget ? outside(event, id) : false
            }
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
  const draggingId = drag.state.draggingGroupId
  const draggingPinned = draggingId !== null && isPinnedId(draggingId)
  const filing = Boolean(folderDrag) && !draggingPinned
  useBotFolderDrag(listRef, filing ? draggingId : null, drag.sessionRef, canReorder)
  function onHandlePointerDown(event: React.PointerEvent<HTMLElement>, id: string) {
    // A pinned row drags alone: it only reorders among the pinned.
    const selected = isPinnedId(id) ? undefined : folderDrag?.selectedEntries
    const keys = selected?.some((entry) => entry.id === id)
      ? selected.map((entry) => entry.id)
      : [id]
    pinnedAtDragStart.current = pinnedIds
    const session = drag.onHandlePointerDown(event, id, keys.length, listRef.current)
    if (session) {
      draggedIdRef.current = id
      setBatch({ keys, clearSelection: folderDrag?.clearSelection })
    }
  }
  const offsets = canReorder && !filing ? drag.state.previewOffsetsById : undefined
  /** The drag props of the row at `index`, counted from the top of the list. */
  const entryDrag = (id: string, index: number): BotSidebarEntryDrag => {
    const pinned = index < pinnedCount
    return {
      bucket: pinned ? PINNED_BOTS_BUCKET : undefined,
      index: pinned ? index : index - pinnedCount,
      dragging: draggingId === id,
      settling: draggingId !== null,
      offset: offsets?.get(id) ?? 0,
      onPointerDown: (event) => onHandlePointerDown(event, id)
    }
  }
  return {
    entryDrag,
    state: drag.state,
    isDragArmed: () => drag.sessionRef.current !== null,
    draggedKeys: batch.keys,
    /** How many rows lead the list pinned. */
    pinnedCount,
    onHandlePointerDown,
    // The line marks a reorder gap, not a drop that files into a folder.
    dropIndicatorY: canReorder && !filing ? drag.state.dropIndicatorY : null
  }
}
