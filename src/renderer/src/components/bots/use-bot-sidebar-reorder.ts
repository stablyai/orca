import { dropInBotFolders, useBotFolderDrag, type FolderDrag } from './use-bot-folder-drag'
import { dropOutsideWindow } from '@/lib/workspace/ownership/window-drop'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  ownerWindowKeyOfWorkspace
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  canMoveToNewWindow,
  moveWindowItem,
  isExistingWindowMoveTarget
} from '@/lib/workspace/ownership/window-move-targets'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { useCallback, useMemo } from 'react'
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
      const owner = ownerWindowKeyOfWorkspace(claim.homeWorkspaceKey, claim.hostId)
      if (owner !== currentWindowKey()) {
        return
      }
      const snapshot = getWindowOwnershipSnapshot()
      if (target === null) {
        return canMoveToNewWindow(owner, snapshot)
          ? moveWindowItem(claim, owner, 'new-window', { dropPoint })
          : undefined
      }
      // A window that cannot hold this bot (a project window, say) refuses with a toast.
      return isExistingWindowMoveTarget(claim, owner, snapshot, target)
        ? moveWindowItem(claim, owner, { windowKey: target }, { dropPoint })
        : Promise.resolve(false)
    })
  }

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
              dropInBotFolders(event, id, listRef.current, folderDrag, entries)
              return true
            }
            return outside(event, id)
          }
        : undefined,
    getScrollContainer: () => listRef.current
  })
  useBotFolderDrag(listRef, folderDrag ? drag.state.draggingGroupId : null)
  return { ...drag, offsets: canReorder && !folderDrag ? drag.state.previewOffsetsById : undefined }
}
