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
import { useCallback, useMemo, useRef, useState } from 'react'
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
import { botErrorMessage } from './bot-presentation'
import { PINNED_BOTS_BUCKET, PINNED_BOTS_PARENT } from './bot-sidebar-pinned-bucket'
import type { BotSidebarEntryDrag } from './BotSidebarDragFrame'
import { isPinnedBotSidebarEntry } from '../../../../shared/bots/bot-sidebar-view'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

/** The Bots section's drag. Pinned and unpinned rows are two buckets, so a drag never moves a row
 *  across the pin; `entries` come pinned first. */
export function useBotSidebarReorder(
  entries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  canReorder: boolean,
  folderDrag?: FolderDrag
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
  const folders = folderDrag?.layout.folders
  const dragItemById = useMemo(() => {
    const items = new Map<string, ProjectGroupHeaderDragItem>(
      // An entry never placed takes no order, so the first drop writes one for every entry.
      entries.map((entry, index) => [
        entry.id,
        {
          parentGroupId: index < pinnedCount ? PINNED_BOTS_PARENT : null,
          tabOrder: (entry.kind === 'bot' ? entry.bot : entry.group).sidebarOrder ?? -1
        }
      ])
    )
    // The drag keys a bucket by a parent it knows.
    items.set(PINNED_BOTS_PARENT, { parentGroupId: null, tabOrder: -1 })
    for (const folder of folders ?? []) {
      items.set(`folder:${folder.id}`, { parentGroupId: null, tabOrder: -1 })
    }
    return items
  }, [entries, folders, pinnedCount])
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
  const commitOrder = useCallback(
    (id: string, sidebarOrder: number) => {
      if (pinnedAtDragStart.current !== pinnedIds) {
        return
      }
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
    [entries, pinnedIds]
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
    onCommitProjectGroupTabOrder: (id, sidebarOrder) => {
      if (canReorder && (!folderDrag || isPinnedId(id))) {
        commitOrder(id, sidebarOrder)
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
                  canReorder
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
    draggedKeys: batch.keys,
    /** How many rows lead the list pinned. */
    pinnedCount,
    onHandlePointerDown,
    // Outside Manual a bot drag only moves out to another window, so it has no reorder gap.
    dropIndicatorY: canReorder && !filing ? drag.state.dropIndicatorY : null
  }
}
