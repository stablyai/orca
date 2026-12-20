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
  function outside(event: PointerEvent, id: string, count: number) {
    return dropOutsideWindow(event, (target, dropPoint) => {
      // Window claims transfer one bot. Reject the whole batch with the standard drop error.
      if (count > 1) {
        return Promise.resolve(false)
      }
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
    onCommitProjectGroupTabOrder: canReorder && !folderDrag ? commitOrder : () => {},
    onWindowDrop:
      folderDrag || window.api?.ownership?.dropTarget
        ? (event, id) => {
            if (folderDrag) {
              if (
                !id.startsWith('folder:') &&
                window.api?.ownership?.dropTarget &&
                outside(event, id, batch.keys.length)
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
            return outside(event, id, batch.keys.length)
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
    const session = drag.onHandlePointerDown(event, id, keys.length)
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
