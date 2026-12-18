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

/** Custom folders' rows (headers with their members) and how a drop among them is saved. */
export type BotSidebarReorderFolders<Row extends { id: string }> = {
  active: boolean
  rows: readonly Row[]
  tabOrder: (row: Row, index: number) => number
  commitDrop: (id: string, index: number) => void
}

/** Drag-reorder controller for the Bots sidebar's single root bucket. */
export function useBotSidebarReorder<Row extends { id: string }>(
  entries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  canReorder: boolean,
  folders?: BotSidebarReorderFolders<Row>
) {
  const folderRows = folders?.rows
  const folderTabOrder = folders?.tabOrder
  const botIdsByBucket = useMemo(
    () =>
      new Map([[ROOT_PROJECT_GROUP_HEADER_BUCKET, (folderRows ?? entries).map(({ id }) => id)]]),
    [entries, folderRows]
  )
  const dragItemById = useMemo(
    () =>
      new Map<string, ProjectGroupHeaderDragItem>(
        folderRows && folderTabOrder
          ? folderRows.map((row, index) => [
              row.id,
              { parentGroupId: null, tabOrder: folderTabOrder(row, index) }
            ])
          : // An entry never placed takes no order, so the first drop writes one for every entry.
            entries.map((entry) => [
              entry.id,
              {
                parentGroupId: null,
                tabOrder: (entry.kind === 'bot' ? entry.bot : entry.group).sidebarOrder ?? -1
              }
            ])
      ),
    [entries, folderRows, folderTabOrder]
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
    onCommitProjectGroupTabOrder: !canReorder
      ? () => {}
      : folders?.active
        ? folders.commitDrop
        : commitOrder,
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
            if (
              ownerWindowKeyOfWorkspace(claim.homeWorkspaceKey, claim.hostId) !== currentWindowKey()
            ) {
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
      : undefined,
    getScrollContainer: () => listRef.current
  })
  return { ...drag, offsets: canReorder ? drag.state.previewOffsetsById : undefined }
}
