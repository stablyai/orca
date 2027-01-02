import {
  dropInBotFolders,
  saveFolderDrop,
  useBotFolderDrag
} from '../../folders/use-bot-folder-drag'
import { useBotMultiDrag, type FolderListDrag } from './use-bot-multi-drag'
import {
  dispatchWindowDropClaims,
  dropOutsideWindow,
  type WindowDropHighlightSource,
  type WindowDropPayload
} from '@/lib/workspace/ownership/window-drop'
import { windowDropLabel } from '@/lib/workspace/ownership/window-drop-label'
import { getWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import type { BotWindowClaim } from '../../../../../../shared/window-ownership/window-claims'
import type { WindowDropHighlightItem } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { startTransition, useCallback, useMemo, useRef, useState } from 'react'
import type React from 'react'
import type { ProjectGroupDragState } from '@/components/sidebar/worktree-list/drag/project-group-header-drag-contract'
import type { DragStart } from '@/components/sidebar/worktree-list/drag/worktree-sidebar-drag-autoscroll'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import { ROOT_PROJECT_GROUP_HEADER_BUCKET } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { readBotHostState, readLiveBotHostIds } from '@/lib/bot-catalog-snapshot'
import { poppedOutBotEntryKeys } from '../../hosts/bot-sidebar-entry-keys'
import { captureBotSortSwitchGuard } from './bot-manual-sort-switch'
import { previewBotOrder } from './bot-order-preview'
import { canSaveBotOrder, saveBotOrder } from './bot-order-save'
import { spliceBotHostBucketOrder } from '#shared/bots/sidebar/bot-sidebar-host-grouping'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

const NO_KEYS: readonly string[] = []

export function useBotSidebarReorder(
  entries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  canReorder: boolean,
  manual: boolean,
  showOrder: (ids: readonly string[]) => void,
  groupedDrag?: FolderListDrag,
  selection?: Pick<FolderListDrag, 'selectedEntries' | 'clearSelection'> & {
    readonly hostBucketById?: ReadonlyMap<string, string>
    readonly hostSectionById?: ReadonlyMap<string, string>
    readonly sectionedOrder?: readonly string[]
  },
  /** In saved order, also what other windows hold, so a drop keeps their places. */
  everyEntry = entries,
  pins = NO_KEYS
) {
  const hostBucketById = selection?.hostBucketById
  const hostSectionById = selection?.hostSectionById
  const sectionedOrder = selection?.sectionedOrder
  // A pin holds no place among the loose rows, whose order is saved on their hosts.
  const botIdsByBucket = useMemo(() => {
    const own = pins.length ? new Set(pins) : null
    const buckets = new Map<string, string[]>()
    for (const { id } of entries) {
      if (own?.has(id)) {
        continue
      }
      const hostKey = hostBucketById?.get(id)
      const bucketKey = hostKey ? `parent:${hostKey}` : ROOT_PROJECT_GROUP_HEADER_BUCKET
      const list = buckets.get(bucketKey) ?? []
      list.push(id)
      buckets.set(bucketKey, list)
    }
    if (buckets.size === 0) {
      buckets.set(ROOT_PROJECT_GROUP_HEADER_BUCKET, [])
    }
    return buckets
  }, [entries, pins, hostBucketById])
  const folders = groupedDrag?.layout.folders
  const folderDrag = canReorder ? groupedDrag : undefined
  const listedEntries = groupedDrag?.visibleEntries
  const dragItemById = useMemo(() => {
    const map = new Map<string, { parentGroupId: string | null }>()
    for (const { id } of entries) {
      const hostKey = hostBucketById?.get(id) ?? null
      map.set(id, { parentGroupId: hostKey })
      if (hostKey && !map.has(hostKey)) {
        map.set(hostKey, { parentGroupId: null })
      }
    }
    for (const folder of folders ?? []) {
      map.set(`folder:${folder.id}`, { parentGroupId: null })
    }
    return map
  }, [entries, folders, hostBucketById])
  const draggedIdRef = useRef<string | null>(null)
  const restingHeightRef = useRef(0)
  const startRef = useRef<DragStart>({ y: 0, scrollTop: 0, scrolled: 0 })
  const commitOrder = useCallback(
    (order: readonly string[]) => {
      const dragged = entries.find(({ id }) => id === draggedIdRef.current)
      if (dragged && !canSaveBotOrder(dragged)) {
        return
      }
      const bucketKey = dragged ? hostSectionById?.get(dragged.id) : undefined
      const nextOrder =
        !manual && bucketKey && hostSectionById && sectionedOrder
          ? spliceBotHostBucketOrder({
              bucketOrder: order,
              fullSectionedOrder: sectionedOrder,
              bucketKey,
              hostSectionById
            })
          : order
      const sortGuard = captureBotSortSwitchGuard()
      const saved = saveBotOrder(nextOrder, everyEntry, manual ? dragged?.id : undefined)
      startTransition(() => previewBotOrder(nextOrder, saved, sortGuard, showOrder))
    },
    [entries, everyEntry, hostSectionById, manual, sectionedOrder, showOrder]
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
      // A folder stays here and sends what is still in this window, folded rows too.
      const folder = folders?.find(({ id }) => draggedIds.includes(`folder:${id}`))
      const members = folder && listedEntries?.filter(({ id }) => folder.keys.includes(id))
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
    onCommitHeaderOrder: canReorder && !folderDrag ? commitOrder : () => {},
    getWindowDropSource: getBotDropSource,
    placeDrag: (point) => {
      setWindowDrop(null)
      return multi.placeDrag(point)
    },
    onWindowDrop:
      folderDrag || pins.length || window.api?.ownership?.dropTarget
        ? (event, id) => {
            if (folderDrag || pins.includes(id)) {
              const drop = window.api?.ownership?.dropTarget && outside(event, id)
              if (drop) {
                return drop
              }
              const keys = batchRef.current.keys
              if (multiId && folderDrag) {
                const drop = multi.dropAt(event)
                if (drop) {
                  const clearSelection = batchRef.current.clearSelection ?? (() => {})
                  const from = { ...folderDrag, clearSelection }
                  saveFolderDrop(drop.target, from, drop.keys, manual, drop.release)
                }
                return true
              }
              if (batchRef.current.clearSelection && keys.every((key) => dragItemById.has(key))) {
                dropInBotFolders(
                  event,
                  id,
                  listRef.current,
                  folderDrag && { ...folderDrag, clearSelection: batchRef.current.clearSelection },
                  keys,
                  canReorder,
                  manual,
                  pins
                )
              }
              return true
            }
            return outside(event, id)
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
  const multi = useBotMultiDrag({
    listRef,
    restingHeightRef,
    startRef,
    grabbedId: multiId,
    keys: multiKeys,
    folderDrag,
    manual
  })
  const pinDrag = draggingId !== null && pins.includes(draggingId)
  const marks = folderDrag ? !multiId : pinDrag
  useBotFolderDrag(listRef, marks ? liveId : null, drag.sessionRef, canReorder)
  function onHandlePointerDown(event: React.PointerEvent<HTMLElement>, id: string) {
    const selected = selection?.selectedEntries ?? folderDrag?.selectedEntries
    const clearSelection = selection?.clearSelection ?? folderDrag?.clearSelection
    const keys = selected?.some((entry) => entry.id === id)
      ? selected.map((entry) => entry.id)
      : [id]
    const draggedCount = folderDrag || window.api?.ownership?.dropTarget ? keys.length : 1
    const session = drag.onHandlePointerDown(event, id, draggedCount, !folderDrag)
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
    draggedKeys: shownKeys,
    onHandlePointerDown,
    listDrag: multi.listDrag,
    offsets: canReorder && !folderDrag && !multi.outside ? state.previewOffsetsById : undefined,
    dropIndicatorY: canReorder && !pinDrag && !multi.outside ? state.dropIndicatorY : null
  }
}
