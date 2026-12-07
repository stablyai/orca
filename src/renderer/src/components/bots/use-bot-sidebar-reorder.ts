import { useCallback, type RefObject } from 'react'
import { toast } from 'sonner'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { botErrorMessage } from './bot-presentation'
import type { useBotSidebarFolderRows } from './use-bot-sidebar-folder-rows'

type Entry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>

/** Bots reorder through the project-group header drag: a bucket per folder, each bot's order saved
 *  on its host. */
export function useBotSidebarReorder(
  entries: readonly Entry[],
  folderRows: Pick<
    ReturnType<typeof useBotSidebarFolderRows>,
    'idsByBucket' | 'itemById' | 'sidebarOrderAt'
  >,
  listRef: RefObject<HTMLDivElement | null>
) {
  const { idsByBucket, itemById, sidebarOrderAt } = folderRows
  const commitOrder = useCallback(
    (id: string, indexInBucket: number) => {
      const sidebarOrder = sidebarOrderAt(id, indexInBucket)
      const entry = entries.find((candidate) => candidate.id === id)
      // A disconnected server's rows keep their place; a first drop doesn't write to them.
      if (
        !entry ||
        sidebarOrder === undefined ||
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
    [entries, sidebarOrderAt]
  )
  return useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: idsByBucket,
    projectGroupById: itemById,
    onCommitProjectGroupTabOrder: commitOrder,
    getScrollContainer: () => listRef.current
  })
}
