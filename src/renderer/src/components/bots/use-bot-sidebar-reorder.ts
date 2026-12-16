import { dropOutsideWindow } from '@/lib/workspace/ownership/window-drop'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  ownerWindowKeyOfWorkspace
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  canMoveToNewWindow,
  moveWindowItem,
  resolveExistingWindowMoveTargets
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

/** Drag-reorder controller for the Bots sidebar's single root bucket. */
export function useBotSidebarReorder(
  entries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  canReorder: boolean
) {
  const botIdsByBucket = useMemo(
    () => new Map([[ROOT_PROJECT_GROUP_HEADER_BUCKET, entries.map(({ id }) => id)]]),
    [entries]
  )
  const dragItemById = useMemo(
    () =>
      new Map<string, ProjectGroupHeaderDragItem>(
        // An entry never placed takes no order, so the first drop writes one for every entry.
        entries.map((entry) => [
          entry.id,
          {
            parentGroupId: null,
            tabOrder: (entry.kind === 'bot' ? entry.bot : entry.group).sidebarOrder ?? -1
          }
        ])
      ),
    [entries]
  )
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
  const drag = useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: botIdsByBucket,
    projectGroupById: dragItemById,
    onCommitProjectGroupTabOrder: canReorder ? commitOrder : () => {},
    onWindowDrop: window.api?.ownership?.dropTarget
      ? (event, id) =>
          dropOutsideWindow(event, (target, dropPoint) => {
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
            return resolveExistingWindowMoveTargets(claim, owner, snapshot).some(
              ({ windowKey }) => windowKey === target
            )
              ? moveWindowItem(claim, owner, { windowKey: target }, { dropPoint })
              : Promise.resolve(false)
          })
      : undefined,
    getScrollContainer: () => listRef.current
  })
  return { ...drag, offsets: canReorder ? drag.state.previewOffsetsById : undefined }
}
