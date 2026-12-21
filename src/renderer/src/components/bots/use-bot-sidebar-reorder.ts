import { dropInBotFolders, useBotFolderDrag, type FolderDrag } from './use-bot-folder-drag'
import { dispatchWindowDropClaims, dropOutsideWindow } from '@/lib/workspace/ownership/window-drop'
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
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'
import { botErrorMessage } from './bot-presentation'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

export function useBotSidebarReorder(
  entries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  canReorder: boolean,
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
      // An entry never placed takes no order, so the first drop writes one for every entry.
      entries.map((entry) => [
        entry.id,
        {
          parentGroupId: null,
          tabOrder: (entry.kind === 'bot' ? entry.bot : entry.group).sidebarOrder ?? -1
        }
      ])
    )
    for (const folder of folders ?? []) {
      items.set(`folder:${folder.id}`, { parentGroupId: null, tabOrder: -1 })
    }
    return items
  }, [entries, folders])
  const commitOrder = useCallback(
    (id: string, sidebarOrder: number) => {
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
    [entries]
  )
  const [batch, setBatch] = useState<{ keys: string[]; clearSelection?: () => void }>({ keys: [] })
  const batchRef = useRef<{ keys: string[]; clearSelection?: () => void }>({ keys: [] })

  const buildBotDropItems = useCallback(
    (id: string): readonly WindowDropHighlightItem[] | null => {
      if (id.startsWith('folder:')) {
        return null
      }
      const draggedIds = batchRef.current.keys.includes(id) ? batchRef.current.keys : [id]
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

  function outside(event: PointerEvent, id: string) {
    const clearSelection = batchRef.current.clearSelection
    return dropOutsideWindow(event, (target, dropPoint) => {
      const items = buildBotDropItems(id)
      if (!items) {
        return undefined
      }
      const availabilityByClaim = new Map(items.map((item) => [item.claim, item.availability]))
      return dispatchWindowDropClaims(
        items.map((item) => item.claim),
        target,
        dropPoint,
        {
          planOptions: (claim) => availabilityByClaim.get(claim) ?? {},
          onSuccess: clearSelection
        }
      )
    })
  }

  const drag = useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: botIdsByBucket,
    projectGroupById: dragItemById,
    onCommitProjectGroupTabOrder: canReorder && !folderDrag ? commitOrder : () => {},
    getWindowDropItems: buildBotDropItems,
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
      setBatch({ keys, clearSelection })
    }
  }
  // Outside Manual a bot drag only moves out to another window, so it has no reorder gap.
  return {
    state: drag.state,
    draggedKeys: batch.keys,
    onHandlePointerDown,
    offsets: canReorder && !folderDrag ? drag.state.previewOffsetsById : undefined,
    dropIndicatorY: canReorder ? drag.state.dropIndicatorY : null
  }
}
