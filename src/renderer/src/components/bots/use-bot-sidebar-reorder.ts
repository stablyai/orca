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
import { useCallback, useMemo, useRef } from 'react'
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
import { useAppStore } from '@/store'
import { botSidebarManualDropOrders } from '../../../../shared/bots/bot-sidebar-view'
import { botErrorMessage } from './bot-presentation'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

/** Drag-reorder controller for the Bots sidebar's single root bucket. */
export function useBotSidebarReorder(
  entries: readonly BotSidebarSelectionEntry[],
  savedEntries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  canReorder: boolean
) {
  const pinnedIds = useAppStore((s) => s.botSidebarView.pinnedIds)
  const dragIds = useMemo(() => {
    const pinned = new Set(pinnedIds)
    return entries.flatMap(({ id }) => (pinned.has(id) ? [] : [id]))
  }, [entries, pinnedIds])
  const botIdsByBucket = useMemo(
    () => new Map([[ROOT_PROJECT_GROUP_HEADER_BUCKET, dragIds]]),
    [dragIds]
  )
  // Every bot can move between windows. Only unpinned rows are in the reorder bucket.
  // A tabOrder of -1 asks for the whole order on each drop.
  const dragItemById = useMemo(
    () =>
      new Map<string, ProjectGroupHeaderDragItem>(
        entries.map(({ id }) => [id, { parentGroupId: null, tabOrder: -1 }])
      ),
    [entries]
  )
  const dropRef = useRef<(string | undefined)[] | null>(null)
  const commitOrder = useCallback(
    (id: string, index: number) => {
      // Validate the whole drop before writing any ranks.
      if (!dropRef.current) {
        const dropped: (string | undefined)[] = []
        dropRef.current = dropped
        queueMicrotask(() => {
          dropRef.current = null
          // Every saved row, shown or filtered out, so a hidden row keeps its slot too.
          const byId = new Map(savedEntries.map((entry) => [entry.id, entry]))
          for (const [entryId, sidebarOrder] of botSidebarManualDropOrders(
            savedEntries.map(({ id }) => id),
            dragIds,
            dropped
          ) ?? []) {
            saveSidebarOrder(byId.get(entryId), sidebarOrder)
          }
        })
      }
      dropRef.current[index] = id
    },
    [savedEntries, dragIds]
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
  const reordering =
    canReorder &&
    drag.state.draggingGroupId !== null &&
    dragIds.includes(drag.state.draggingGroupId)
  return {
    ...drag,
    pinnedCount: entries.length - dragIds.length,
    offsets: reordering ? drag.state.previewOffsetsById : undefined,
    dropIndicatorY: reordering ? drag.state.dropIndicatorY : null
  }
}

function saveSidebarOrder(entry: BotSidebarSelectionEntry | undefined, sidebarOrder: number): void {
  const owner = entry && (entry.kind === 'bot' ? entry.bot : entry.group)
  // Skip unchanged ranks and hosts we can't write to.
  if (!entry || !owner || owner.sidebarOrder === sidebarOrder) {
    return
  }
  if (readBotHostState(owner.hostId) !== 'live') {
    return
  }
  const saved =
    entry.kind === 'group'
      ? callBotRpc(entry.group, 'bots.groups.reorder', { groupId: entry.group.id, sidebarOrder })
      : updateBot(entry.bot, { sidebarOrder })
  saved.catch((error: unknown) => toast.error(botErrorMessage(error)))
}
