import {
  applyBotDragLiftToRows,
  computeInitialBotDropGap,
  dropInBotFolders,
  useBotFolderDrag,
  type BotDropGapRow,
  type FolderDrag
} from './use-bot-folder-drag'
import type { BotFolder } from './bot-sidebar-folders'
import { dispatchWindowDropClaims, dropOutsideWindow } from '@/lib/workspace/ownership/window-drop'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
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
import {
  isSharedBotHost,
  setSharedBotSidebarOrder
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { captureBotSortSwitchGuard, switchBotSortToManualAfterDrop } from './bot-manual-sort-switch'
import { botErrorMessage } from './bot-presentation'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

const EMPTY_LIFTED_KEYS: ReadonlySet<string> = new Set()

export function useBotSidebarReorder<
  TRow extends { id: string; kind?: string } = BotSidebarSelectionEntry
>(
  entries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  canReorder: boolean,
  manual: boolean,
  folderDrag?: FolderDrag & {
    readonly rows: readonly TRow[]
    readonly folderByKey: ReadonlyMap<string, BotFolder>
  },
  selection?: {
    readonly selectedEntries: readonly BotSidebarSelectionEntry[]
    readonly clearSelection: () => void
  },
  allRows?: readonly TRow[]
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
  function outside(event: PointerEvent, id: string) {
    const draggedIds = batch.keys.includes(id) ? batch.keys : [id]
    const clearSelection = batch.clearSelection
    return dropOutsideWindow(event, (target, dropPoint) => {
      const claims: BotWindowClaim[] = []
      for (const draggedId of draggedIds) {
        const entry = entries.find((candidate) => candidate.id === draggedId)
        if (!entry) {
          return undefined
        }
        const item = entry.kind === 'bot' ? entry.bot : entry.group
        claims.push({
          kind: 'bot',
          hostId: item.hostId,
          homeWorkspaceKey: folderWorkspaceKey(entry.home.id),
          botId: item.id
        })
      }
      return dispatchWindowDropClaims(claims, target, dropPoint, {
        planOptions: (claim) => ({
          available: readBotHostState(claim.hostId) === 'live',
          allowReleaseWhenUnavailable: true
        }),
        onSuccess: clearSelection
      })
    })
  }

  const [batch, setBatch] = useState<{ keys: string[]; clearSelection?: () => void }>({ keys: [] })
  const drag = useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: botIdsByBucket,
    projectGroupById: dragItemById,
    onCommitProjectGroupTabOrder: canReorder && !folderDrag ? commitOrder : () => {},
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
  const draggingId = drag.state.draggingGroupId
  const liftedKeys = useMemo<ReadonlySet<string>>(() => {
    if (!draggingId || draggingId.startsWith('folder:')) {
      return EMPTY_LIFTED_KEYS
    }
    if (folderDrag) {
      return new Set(batch.keys.includes(draggingId) ? batch.keys : [draggingId])
    }
    // Without folders, only the grabbed row reorders inside the window; outside, all selected items move.
    if (drag.outsideWindow && batch.keys.includes(draggingId)) {
      return new Set(batch.keys)
    }
    return new Set([draggingId])
  }, [batch.keys, drag.outsideWindow, draggingId, folderDrag])

  const initialGap = useMemo(
    () =>
      folderDrag && draggingId && !draggingId.startsWith('folder:')
        ? computeInitialBotDropGap(folderDrag.rows, draggingId, liftedKeys, folderDrag.folderByKey)
        : null,
    [draggingId, folderDrag, liftedKeys]
  )

  const dropGap = useBotFolderDrag(
    listRef,
    folderDrag ? draggingId : null,
    drag.sessionRef,
    canReorder,
    {
      outsideWindow: drag.outsideWindow,
      initialGap
    }
  )
  function onHandlePointerDown(event: React.PointerEvent<HTMLElement>, id: string) {
    const selected = selection?.selectedEntries ?? folderDrag?.selectedEntries
    const clearSelection = selection?.clearSelection ?? folderDrag?.clearSelection
    const keys = selected?.some((entry) => entry.id === id)
      ? selected.map((entry) => entry.id)
      : [id]
    const draggedCount = folderDrag || window.api?.ownership?.dropTarget ? keys.length : 1
    const session = drag.onHandlePointerDown(event, id, draggedCount, !folderDrag)
    if (session) {
      draggedIdRef.current = id
      setBatch({ keys, clearSelection })
    }
  }
  const liftFromFlow =
    draggingId !== null &&
    !draggingId.startsWith('folder:') &&
    (Boolean(folderDrag) || (drag.outsideWindow && liftedKeys.size > 1))
  const sourceRows = folderDrag?.rows ?? allRows
  const displayRows = useMemo<(TRow | BotDropGapRow)[] | undefined>(
    () =>
      sourceRows
        ? liftFromFlow
          ? applyBotDragLiftToRows(
              sourceRows,
              liftedKeys,
              dropGap,
              folderDrag?.folderByKey,
              drag.grabbedHeight
            )
          : sourceRows.slice()
        : undefined,
    [drag.grabbedHeight, dropGap, folderDrag?.folderByKey, liftFromFlow, liftedKeys, sourceRows]
  )
  return {
    state: drag.state,
    draggedKeys: batch.keys,
    liftedKeys,
    liftFromFlow,
    displayRows,
    dropGap,
    grabbedHeight: drag.grabbedHeight,
    onHandlePointerDown,
    offsets:
      canReorder && !folderDrag && !drag.outsideWindow ? drag.state.previewOffsetsById : undefined,
    dropIndicatorY:
      canReorder && !folderDrag && !drag.outsideWindow ? drag.state.dropIndicatorY : null
  }
}
