import { dropInBotFolders, saveFolderDrop, useBotFolderDrag } from './use-bot-folder-drag'
import { useBotMultiDrag, type FolderListDrag } from './use-bot-multi-drag'
import {
  dispatchWindowDropClaims,
  dropOutsideWindow,
  windowDropLabel,
  type WindowDropHighlightSource,
  type WindowDropPayload
} from '@/lib/workspace/ownership/window-drop'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import type { WindowDropHighlightItem } from '../../../../shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { useCallback, useMemo, useRef, useState } from 'react'
import type React from 'react'
import { toast } from 'sonner'
import type { ProjectGroupDragState } from '@/components/sidebar/worktree-list/drag/project-group-header-drag-contract'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import {
  ROOT_PROJECT_GROUP_HEADER_BUCKET,
  type ProjectGroupHeaderDragItem
} from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState, readLiveBotHostIds } from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'
import {
  isSharedBotHost,
  setSharedBotSidebarOrder
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { captureBotSortSwitchGuard, switchBotSortToManualAfterDrop } from './bot-manual-sort-switch'
import { botErrorMessage } from './bot-presentation'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

const NO_KEYS: readonly string[] = []

export function useBotSidebarReorder(
  entries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  canReorder: boolean,
  manual: boolean,
  folderDrag?: FolderListDrag,
  selection?: {
    readonly selectedEntries: readonly BotSidebarSelectionEntry[]
    readonly clearSelection: () => void
  }
) {
  const botIdsByBucket = useMemo(
    () => new Map([[ROOT_PROJECT_GROUP_HEADER_BUCKET, entries.map(({ id }) => id)]]),
    [entries]
  )
  const folders = folderDrag?.layout.folders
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
  const restingHeightRef = useRef(0)
  const pendingWritesRef = useRef<Promise<unknown>[] | null>(null)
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
      let writes = pendingWritesRef.current
      if (!writes) {
        writes = []
        pendingWritesRef.current = writes
        const batchWrites = writes
        const sortGuard = captureBotSortSwitchGuard()
        queueMicrotask(() => {
          if (pendingWritesRef.current === batchWrites) {
            pendingWritesRef.current = null
          }
          Promise.all(batchWrites).then(
            () => {
              const canSwitch = sortGuard.shouldSwitch()
              sortGuard.release()
              if (canSwitch) {
                switchBotSortToManualAfterDrop()
              }
            },
            (error: unknown) => {
              sortGuard.release()
              toast.error(botErrorMessage(error))
            }
          )
        })
      }
      if (owner.sidebarOrder === sidebarOrder) {
        return
      }
      const saved = isShared
        ? setSharedBotSidebarOrder(entry.bot.hostId, sidebarOrder)
        : entry.kind === 'group'
          ? callBotRpc(entry.group, 'bots.groups.reorder', {
              groupId: entry.group.id,
              sidebarOrder
            })
          : updateBot(entry.bot, { sidebarOrder })
      writes.push(saved)
    },
    [entries]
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
      for (const draggedId of draggedIds) {
        if (draggedId.startsWith('folder:')) {
          return null
        }
        const entry = entries.find((candidate) => candidate.id === draggedId)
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
        ? { items, label: windowDropLabel(items.length, of, firstName) }
        : null
    },
    [entries]
  )

  const draggedIdsFor = useCallback(
    (id: string): readonly string[] =>
      batchRef.current.keys.includes(id) ? batchRef.current.keys : [id],
    []
  )

  const getBotDropSource = useCallback(
    (id: string): WindowDropHighlightSource | null => {
      if (id.startsWith('folder:')) {
        return null
      }
      const draggedIds = draggedIdsFor(id)
      return {
        deps: [draggedIds, entries, readLiveBotHostIds()],
        build: () => buildBotDrop(draggedIds)
      }
    },
    [buildBotDrop, draggedIdsFor, entries]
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
    onCommitProjectGroupTabOrder: canReorder && !folderDrag ? commitOrder : () => {},
    getWindowDropSource: getBotDropSource,
    placeDrag: (point) => {
      setWindowDrop(null)
      return multi.placeDrag(point)
    },
    onWindowDrop:
      folderDrag || window.api?.ownership?.dropTarget
        ? (event, id) => {
            if (folderDrag) {
              const drop =
                !id.startsWith('folder:') && window.api?.ownership?.dropTarget && outside(event, id)
              if (drop) {
                return drop
              }
              const keys = batchRef.current.keys
              if (multiId) {
                const target = multi.dropAt(event)
                if (target) {
                  const clearSelection = batchRef.current.clearSelection ?? (() => {})
                  saveFolderDrop(target, { ...folderDrag, clearSelection }, multiKeys, manual)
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
    grabbedId: multiId,
    keys: multiKeys,
    folderDrag,
    manual
  })
  useBotFolderDrag(listRef, folderDrag && !multiId ? liveId : null, drag.sessionRef, canReorder)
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
      setDraggedKeys(keys)
    }
  }
  return {
    state,
    draggedKeys: shownKeys,
    onHandlePointerDown,
    listDrag: multi.listDrag,
    offsets: canReorder && !folderDrag && !multi.outside ? state.previewOffsetsById : undefined,
    dropIndicatorY: canReorder && !multi.outside ? state.dropIndicatorY : null
  }
}
