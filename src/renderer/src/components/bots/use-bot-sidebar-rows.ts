import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import {
  getBotSidebarListRows,
  type BotSidebarListRow
} from '../../../../shared/bots/bot-sidebar-group-rows'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { botErrorMessage } from './bot-presentation'
import { getBotSidebarDragBuckets } from './bot-sidebar-drag-buckets'
import { botGroupMemberEntryKeys } from './bot-sidebar-entry-keys'
import { selectOpenBotGroupId, unfoldBotGroupHolding } from './bot-sidebar-open-group'
import { useBotGroupJoinDrag } from './use-bot-group-join-drag'

type Entry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>
export type BotSidebarRow = BotSidebarListRow<Bot, BotGroup, FolderWorkspace>

/**
 * The Bots section's rows (groups first, the open one's members under it, then bots in no group)
 * with their drags: rows reorder within their kind, and a bot dropped on a group's row joins it.
 */
export function useBotSidebarRows({
  entries,
  listRef
}: {
  /** Bots and groups as the options arrange them. */
  entries: readonly Entry[]
  listRef: React.RefObject<HTMLDivElement | null>
}) {
  const openGroupId = useAppStore(selectOpenBotGroupId)
  const rows = useMemo(
    () => getBotSidebarListRows(entries, botGroupMemberEntryKeys, openGroupId),
    [entries, openGroupId]
  )
  const rowsRef = useRef(rows)
  useLayoutEffect(() => {
    rowsRef.current = rows
  })
  // A bot a search pick, reveal or rename shows may list only inside a folded group: unfold it first.
  const unfoldGroupFor = useCallback(
    (entryKey: string) => unfoldBotGroupHolding(rowsRef.current, entryKey),
    []
  )
  const joinTargets = useMemo(
    () =>
      new Map(
        rows.flatMap((row) =>
          row.kind === 'group'
            ? [
                [
                  row.id,
                  { group: row.group, memberIds: botGroupMemberEntryKeys(row.group) }
                ] as const
              ]
            : []
        )
      ),
    [rows]
  )
  const join = useBotGroupJoinDrag({ listRef, targets: joinTargets })
  const { holdsDrop } = join
  // Rows reorder through the project-group header drag, each row's order saved on its host.
  const buckets = useMemo(() => getBotSidebarDragBuckets(rows), [rows])
  const commitOrder = useCallback(
    (id: string, sidebarOrder: number) => {
      const entry = entries.find((candidate) => candidate.id === id)
      // A drop on a group's row joins it or does nothing; it never moves the bot's place too.
      // A disconnected server's rows keep their place; a first drop doesn't write to them.
      if (
        holdsDrop() ||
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
    [entries, holdsDrop]
  )
  const drag = useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: buckets.idsByBucket,
    projectGroupById: buckets.itemById,
    onCommitProjectGroupTabOrder: commitOrder,
    getScrollContainer: () => listRef.current
  })
  return { rows, unfoldGroupFor, buckets, drag, join }
}
