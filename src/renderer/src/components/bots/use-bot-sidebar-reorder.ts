import { dropInBotFolders, useBotFolderDrag, type FolderDrag } from './use-bot-folder-drag'
import { dropOutsideWindow } from '@/lib/workspace/ownership/window-drop'
import {
  claimWindowItems,
  currentWindowKey,
  planWindowMoveFromSnapshot,
  releaseWindowItemsToTarget,
  releaseWindowItemToTarget
} from '@/lib/workspace/ownership/window-ownership-client'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import type { WindowMoveAction } from '../../../../shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { useCallback, useMemo, useState } from 'react'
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
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

export function useBotSidebarReorder(
  entries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  canReorder: boolean,
  folderDrag?: FolderDrag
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
  function outside(event: PointerEvent, id: string) {
    const draggedIds = batch.keys.includes(id) ? batch.keys : [id]
    const clearSelection = batch.clearSelection
    return dropOutsideWindow(event, (target, dropPoint) => {
      const sourceWindowKey = currentWindowKey()
      const claims: BotWindowClaim[] = []
      const planned: WindowMoveAction[] = []
      for (const draggedId of draggedIds) {
        const entry = entries.find((candidate) => candidate.id === draggedId)
        if (entry?.kind !== 'bot') {
          return target !== null ? Promise.resolve(false) : undefined
        }
        const { bot, home } = entry
        const claim: BotWindowClaim = {
          kind: 'bot',
          hostId: bot.hostId,
          homeWorkspaceKey: folderWorkspaceKey(home.id),
          botId: bot.id
        }
        const available = readBotHostState(bot.hostId) === 'live'
        const action = planWindowMoveFromSnapshot(claim, target, {
          sourceWindowKey,
          available,
          allowReleaseWhenUnavailable: true
        })
        if (action.action === 'refuse') {
          if (
            target !== null &&
            (action.reason === 'incompatible_target' ||
              action.reason === 'unavailable' ||
              action.reason === 'not_owned_by_source')
          ) {
            return Promise.resolve(false)
          }
          return undefined
        }
        claims.push(claim)
        planned.push(action)
      }
      if (claims.length === 0) {
        return undefined
      }
      const move =
        target === null
          ? claimWindowItems(claims, 'new-window', { dropPoint, sourceWindowKey })
          : planned.every((action) => action.action === 'release')
            ? claims.length === 1 && planned[0].action === 'release'
              ? releaseWindowItemToTarget(planned[0].releaseWindowKey, claims[0], {
                  targetWindowKey: target,
                  sourceWindowKey: planned[0].releaseWindowKey
                })
              : releaseWindowItemsToTarget(claims, { targetWindowKey: target, sourceWindowKey })
            : claimWindowItems(claims, { windowKey: target }, { dropPoint, sourceWindowKey })
      if (claims.length > 1 && clearSelection) {
        return move.then((result) => {
          if (result.ok) {
            clearSelection()
          }
          return result
        })
      }
      return move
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
    const selected = folderDrag?.selectedEntries
    const keys = selected?.some((entry) => entry.id === id)
      ? selected.map((entry) => entry.id)
      : [id]
    const session = drag.onHandlePointerDown(event, id, keys.length, listRef.current)
    if (session) {
      setBatch({ keys, clearSelection: folderDrag?.clearSelection })
    }
  }
  return {
    state: drag.state,
    draggedKeys: batch.keys,
    onHandlePointerDown,
    offsets: canReorder && !folderDrag ? drag.state.previewOffsetsById : undefined
  }
}
