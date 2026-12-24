import { dropInBotFolders, saveFolderDrop, useBotFolderDrag } from './use-bot-folder-drag'
import { useBotMultiDrag, type FolderListDrag } from './use-bot-multi-drag'
import {
  dispatchWindowDropClaims,
  dropOutsideWindow,
  type WindowDropHighlightSource,
  type WindowDropPayload
} from '@/lib/workspace/ownership/window-drop'
import { windowDropLabel } from '@/lib/workspace/ownership/window-drop-label'
import { getWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import type { WindowDropHighlightItem } from '../../../../shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { startTransition, useCallback, useMemo, useRef, useState } from 'react'
import type React from 'react'
import type { ProjectGroupDragState } from '@/components/sidebar/worktree-list/drag/project-group-header-drag-contract'
import type { DragStart } from '@/components/sidebar/worktree-list/drag/worktree-sidebar-drag-autoscroll'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import { ROOT_PROJECT_GROUP_HEADER_BUCKET } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { readBotHostState, readLiveBotHostIds } from '@/lib/bot-catalog-snapshot'
import { poppedOutBotEntryKeys } from './bot-sidebar-entry-keys'
import { captureBotSortSwitchGuard } from './bot-manual-sort-switch'
import { previewBotOrder } from './bot-order-preview'
import { canSaveBotOrder, saveBotOrder } from './bot-order-save'
import { PINNED_BOTS_BUCKET, PINNED_BOTS_PARENT } from './bot-sidebar-pinned-bucket'
import { isPinnedBotSidebarEntry } from '../../../../shared/bots/bot-sidebar-view'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

const NO_KEYS: readonly string[] = []

/** The Bots section's drag. Pinned and unpinned rows are two buckets, so a drag never moves a row
 *  across the pin; `entries` come pinned first. Over another window a pinned row moves as any other. */
export function useBotSidebarReorder(
  entries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  canReorder: boolean,
  manual: boolean,
  showOrder: (ids: readonly string[]) => void,
  groupedDrag?: FolderListDrag,
  selection?: Pick<FolderListDrag, 'selectedEntries' | 'clearSelection'>,
  /** In saved order, also what other windows hold, so a drop keeps their places. */
  everyEntry = entries
) {
  const { pinnedIds, unpinnedIds } = useMemo(() => {
    const pinnedIds = new Set(entries.filter(isPinnedBotSidebarEntry).map(({ id }) => id))
    const unpinnedIds = entries.flatMap(({ id }) => (pinnedIds.has(id) ? [] : [id]))
    return { pinnedIds, unpinnedIds }
  }, [entries])
  const botIdsByBucket = useMemo(
    () =>
      new Map([
        [PINNED_BOTS_BUCKET, [...pinnedIds]],
        [ROOT_PROJECT_GROUP_HEADER_BUCKET, unpinnedIds]
      ]),
    [pinnedIds, unpinnedIds]
  )
  // A pin or unpin landing mid-drag (another device) moves rows between the parts; that drop writes nothing.
  const pinnedKey = [...pinnedIds].toSorted().join('\n')
  const pinnedKeyAtStart = useRef<string | null>(null)
  const folders = groupedDrag?.layout.folders
  const folderDrag = canReorder ? groupedDrag : undefined
  const listedEntries = groupedDrag?.visibleEntries
  const dragItemById = useMemo(() => {
    const folderIds = folders?.map(({ id }) => `folder:${id}`) ?? []
    // The drag keys a bucket by a parent it knows.
    const ids = [PINNED_BOTS_PARENT, ...entries.map(({ id }) => id), ...folderIds]
    return new Map(
      ids.map((id) => [id, { parentGroupId: pinnedIds.has(id) ? PINNED_BOTS_PARENT : null }])
    )
  }, [entries, folders, pinnedIds])
  const draggedIdRef = useRef<string | null>(null)
  const restingHeightRef = useRef(0)
  const startRef = useRef<DragStart>({ y: 0, scrollTop: 0, scrolled: 0 })
  const commitOrder = useCallback(
    (part: readonly string[], draggedId: string) => {
      // Folders file the unpinned rows on this device; the pinned keep their host's order.
      if (pinnedKeyAtStart.current !== pinnedKey || (folderDrag && !pinnedIds.has(draggedId))) {
        return
      }
      const dragged = entries.find(({ id }) => id === draggedIdRef.current)
      if (dragged && !canSaveBotOrder(dragged)) {
        return
      }
      // Outside Manual the drop switches to it, so the other part is saved as shown too.
      const order =
        manual || folderDrag
          ? part
          : pinnedIds.has(draggedId)
            ? [...part, ...unpinnedIds]
            : [...pinnedIds, ...part]
      const sortGuard = captureBotSortSwitchGuard()
      const saved = saveBotOrder(order, everyEntry, manual ? dragged?.id : undefined)
      startTransition(() => previewBotOrder(order, saved, sortGuard, showOrder))
    },
    [entries, everyEntry, folderDrag, manual, pinnedIds, pinnedKey, showOrder, unpinnedIds]
  )
  const [draggedKeys, setDraggedKeys] = useState<string[]>([])
  // The list as it was let go over another window, held until that drop is answered.
  const [windowDrop, setWindowDrop] = useState<{
    state: ProjectGroupDragState
    keys: readonly string[]
  } | null>(null)
  const batchRef = useRef<{ keys: string[]; clearSelection?: () => void }>({ keys: [] })

  const buildBotDrop = useCallback(
    (draggedIds: readonly string[]): WindowDropPayload | null => {
      const items: WindowDropHighlightItem[] = []
      let firstName: string | undefined
      let of: 'bots' | 'items' = 'bots'
      // A folder stays here and sends what is still in this window, folded rows too, but not its
      // pinned members, which are listed outside it.
      const folder = folders?.find(({ id }) => draggedIds.includes(`folder:${id}`))
      const members =
        folder &&
        listedEntries?.filter(
          (entry) => folder.keys.includes(entry.id) && !isPinnedBotSidebarEntry(entry)
        )
      const elsewhere = members && poppedOutBotEntryKeys(members, getWindowOwnershipIndex())
      const dragged = members
        ? members.filter(({ id }) => !elsewhere?.has(id))
        : draggedIds.map((id) => entries.find((candidate) => candidate.id === id))
      for (const entry of dragged) {
        if (!entry) {
          return null
        }
        const item = entry.kind === 'bot' ? entry.bot : entry.group
        if (items.length === 0) {
          firstName = item.name
        }
        if (entry.kind !== 'bot') {
          of = 'items'
        }
        const claim: BotWindowClaim = {
          kind: 'bot',
          hostId: item.hostId,
          homeWorkspaceKey: folderWorkspaceKey(entry.home.id),
          botId: item.id
        }
        items.push({
          claim,
          availability: {
            available: readBotHostState(item.hostId) === 'live',
            allowReleaseWhenUnavailable: true
          }
        })
      }
      return items.length > 0
        ? {
            items,
            label: windowDropLabel(folder ? 1 : items.length, of, folder?.name ?? firstName)
          }
        : null
    },
    [entries, folders, listedEntries]
  )

  const draggedIdsFor = useCallback(
    (id: string): readonly string[] =>
      batchRef.current.keys.includes(id) ? batchRef.current.keys : [id],
    []
  )

  const getBotDropSource = useCallback(
    (id: string): WindowDropHighlightSource => {
      const draggedIds = draggedIdsFor(id)
      return {
        deps: [
          draggedIds,
          entries,
          folders,
          listedEntries,
          readLiveBotHostIds(),
          getWindowOwnershipIndex()
        ],
        build: () => buildBotDrop(draggedIds)
      }
    },
    [buildBotDrop, draggedIdsFor, entries, folders, listedEntries]
  )

  function outside(event: PointerEvent, id: string) {
    // Capture the batch reference synchronously before awaiting dropTarget; new drags replace the array.
    const draggedIds = draggedIdsFor(id)
    const clearSelection = batchRef.current.clearSelection
    const drop = dropOutsideWindow(event, (target, dropPoint, deadline) => {
      const items = buildBotDrop(draggedIds)?.items ?? []
      const options = { onSuccess: clearSelection, deadline }
      return dispatchWindowDropClaims(items, target, dropPoint, options)
    })
    if (drop) {
      const held = { state: drag.state, keys: draggedIds }
      setWindowDrop(held)
      void drop.settled.then(() => setWindowDrop((current) => (current === held ? null : current)))
    }
    return drop
  }

  const drag = useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: botIdsByBucket,
    projectGroupById: dragItemById,
    onCommitHeaderOrder: canReorder ? commitOrder : () => {},
    getWindowDropSource: getBotDropSource,
    placeDrag: (point) => {
      setWindowDrop(null)
      return multi.placeDrag(point)
    },
    onWindowDrop:
      folderDrag || window.api?.ownership?.dropTarget
        ? (event, id) => {
            if (folderDrag && !pinnedIds.has(id)) {
              const drop = window.api?.ownership?.dropTarget && outside(event, id)
              if (drop) {
                return drop
              }
              const keys = batchRef.current.keys
              if (multiId) {
                const target = multi.dropAt(event)
                if (target) {
                  const clearSelection = batchRef.current.clearSelection ?? (() => {})
                  const filed = multiKeys.filter((key) => !pinnedIds.has(key))
                  saveFolderDrop(target, { ...folderDrag, clearSelection }, filed, manual)
                }
                return true
              }
              if (batchRef.current.clearSelection && keys.every((key) => dragItemById.has(key))) {
                dropInBotFolders(
                  event,
                  id,
                  listRef.current,
                  { ...folderDrag, clearSelection: batchRef.current.clearSelection },
                  keys,
                  canReorder,
                  manual
                )
              }
              return true
            }
            return window.api?.ownership?.dropTarget ? outside(event, id) : false
          }
        : undefined,
    getScrollContainer: () => listRef.current
  })
  const liveId = drag.state.draggingGroupId
  const heldId = windowDrop?.state.draggingGroupId
  // Once the grabbed row has left the list there is nothing to hold a place for.
  const held = liveId === null && heldId && dragItemById.has(heldId) ? windowDrop : null
  const state = held?.state ?? drag.state
  const shownKeys = held?.keys ?? draggedKeys
  // Entries can leave the catalog mid-drag; the rest still move.
  const multiKeys =
    shownKeys.length > 1 ? shownKeys.filter((key) => dragItemById.has(key)) : NO_KEYS
  const draggingId = state.draggingGroupId
  const multiId = draggingId !== null && multiKeys.length > 0 ? draggingId : null
  // A pinned row only reorders here, as every row does without folders.
  const filing = draggingId !== null && pinnedIds.has(draggingId) ? undefined : folderDrag
  const multi = useBotMultiDrag({
    listRef,
    restingHeightRef,
    startRef,
    grabbedId: multiId,
    keys: multiKeys,
    pinnedIds,
    folderDrag: filing,
    manual
  })
  useBotFolderDrag(listRef, filing && !multiId ? liveId : null, drag.sessionRef, canReorder)
  function onHandlePointerDown(event: React.PointerEvent<HTMLElement>, id: string) {
    const selected = selection?.selectedEntries ?? folderDrag?.selectedEntries
    const clearSelection = selection?.clearSelection ?? folderDrag?.clearSelection
    const keys = selected?.some((entry) => entry.id === id)
      ? selected.map((entry) => entry.id)
      : [id]
    const draggedCount = folderDrag || window.api?.ownership?.dropTarget ? keys.length : 1
    pinnedKeyAtStart.current = pinnedKey
    const files = folderDrag && !pinnedIds.has(id)
    const session = drag.onHandlePointerDown(event, id, draggedCount, !files)
    if (session) {
      batchRef.current = { keys, clearSelection }
      draggedIdRef.current = id
      restingHeightRef.current = listRef.current?.offsetHeight ?? 0
      startRef.current = {
        y: event.clientY,
        scrollTop: listRef.current?.scrollTop ?? 0,
        scrolled: 0
      }
      setDraggedKeys(keys)
    }
  }
  return {
    state,
    isDragArmed: () => drag.sessionRef.current !== null,
    /** What a drop here could move out of a folder. */
    draggedKeys: filing ? shownKeys : NO_KEYS,
    /** How many rows lead the list pinned. */
    pinnedCount: pinnedIds.size,
    onHandlePointerDown,
    listDrag: multi.listDrag,
    offsets: canReorder && !filing && !multi.outside ? state.previewOffsetsById : undefined,
    // The line marks a reorder gap, not a drop that files into a folder.
    dropIndicatorY: canReorder && !filing && !multi.outside ? state.dropIndicatorY : null
  }
}
