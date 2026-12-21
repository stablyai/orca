import { dropInBotFolders, useBotFolderDrag, type FolderDrag } from './use-bot-folder-drag'
import {
  dispatchWindowDropClaims,
  dropOutsideWindow,
  type WindowDropHighlightSource
} from '@/lib/workspace/ownership/window-drop'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import type { WindowDropHighlightItem } from '../../../../shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { useCallback, useMemo, useRef, useState } from 'react'
import type React from 'react'
import { toast } from 'sonner'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import type { SidebarDragPreviewEntry } from '@/components/sidebar/worktree-list/drag/sidebar-drag-preview-model'
import type { SidebarDragPreviewPillSpec } from '@/components/sidebar/worktree-list/drag/sidebar-drag-preview-pill-dom'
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

export function useBotSidebarReorder(
  entries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  canReorder: boolean,
  manual: boolean,
  folderDrag?: FolderDrag,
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
  const batchRef = useRef<{ keys: string[]; clearSelection?: () => void }>({ keys: [] })

  const buildBotDropItems = useCallback(
    (draggedIds: readonly string[]): readonly WindowDropHighlightItem[] | null => {
      const items: WindowDropHighlightItem[] = []
      for (const draggedId of draggedIds) {
        if (draggedId.startsWith('folder:')) {
          return null
        }
        const entry = entries.find((candidate) => candidate.id === draggedId)
        if (!entry) {
          return null
        }
        const item = entry.kind === 'bot' ? entry.bot : entry.group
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
      return items.length > 0 ? items : null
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
        build: () => buildBotDropItems(draggedIds)
      }
    },
    [buildBotDropItems, draggedIdsFor, entries]
  )

  function outside(event: PointerEvent, id: string) {
    // Capture the batch reference synchronously before awaiting dropTarget; new drags replace the array.
    const draggedIds = draggedIdsFor(id)
    const clearSelection = batchRef.current.clearSelection
    return dropOutsideWindow(event, (target, dropPoint) => {
      const items = buildBotDropItems(draggedIds)
      return items
        ? dispatchWindowDropClaims(items, target, dropPoint, { onSuccess: clearSelection })
        : undefined
    })
  }

  const drag = useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: botIdsByBucket,
    projectGroupById: dragItemById,
    onCommitProjectGroupTabOrder: canReorder && !folderDrag ? commitOrder : () => {},
    getWindowDropSource: getBotDropSource,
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
              const keys = batchRef.current.keys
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
  useBotFolderDrag(
    listRef,
    folderDrag ? drag.state.draggingGroupId : null,
    drag.sessionRef,
    canReorder
  )
  function onHandlePointerDown(event: React.PointerEvent<HTMLElement>, id: string) {
    const selected = selection?.selectedEntries ?? folderDrag?.selectedEntries
    const clearSelection = selection?.clearSelection ?? folderDrag?.clearSelection
    const useSelection = Boolean(selected?.some((entry) => entry.id === id))
    const keys = useSelection && selected ? selected.map((entry) => entry.id) : [id]
    const list = listRef.current
    const kindForRow = (key: string, row: HTMLElement): 'bot' | 'group' => {
      const matched = selected?.find((entry) => entry.id === key)
      if (matched) {
        return matched.kind === 'group' ? 'group' : 'bot'
      }
      return row.querySelector('[data-testid="bot-group-faces"]') !== null ? 'group' : 'bot'
    }
    const pressed: SidebarDragPreviewEntry<HTMLElement> = {
      id,
      kind: kindForRow(id, event.currentTarget),
      data: event.currentTarget
    }
    const selectedEntries: SidebarDragPreviewEntry<HTMLElement>[] =
      useSelection && selected && list
        ? selected.flatMap((entry) => {
            const row = list.querySelector<HTMLElement>(
              `[data-bot-sidebar-entry="${CSS.escape(entry.id)}"]`
            )
            if (!row) {
              return []
            }
            return [{ id: entry.id, kind: entry.kind === 'group' ? 'group' : 'bot', data: row }]
          })
        : [pressed]
    const pill: SidebarDragPreviewPillSpec = {
      kind: 'bot-entries',
      pressed,
      selected: selectedEntries,
      labelEntries: useSelection && selected ? selected : [pressed],
      totalCount: keys.length
    }
    const session = drag.onHandlePointerDown(event, id, keys.length, pill)
    if (session) {
      batchRef.current = { keys, clearSelection }
      draggedIdRef.current = id
      setDraggedKeys(keys)
    }
  }
  return {
    state: drag.state,
    draggedKeys,
    onHandlePointerDown,
    offsets: canReorder && !folderDrag ? drag.state.previewOffsetsById : undefined,
    dropIndicatorY: canReorder ? drag.state.dropIndicatorY : null
  }
}
