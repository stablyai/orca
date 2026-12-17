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
import { mapFilteredOrderToGlobalUpdates } from '../../../../shared/bots/bot-sidebar-tab-order'
import { botErrorMessage } from './bot-presentation'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

function saveEntrySidebarOrder(entry: BotSidebarSelectionEntry, sidebarOrder: number): void {
  // A disconnected server's rows keep their place; a first drop doesn't write to them.
  if (readBotHostState((entry.kind === 'bot' ? entry.bot : entry.group).hostId) !== 'live') {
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
}

/** Drag-reorder controller for the Bots sidebar's single root bucket. */
export function useBotSidebarReorder(
  entries: readonly BotSidebarSelectionEntry[],
  allEntries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  canReorder: boolean,
  tabDropCommitRef?: React.RefObject<((event: PointerEvent, entryId: string) => boolean) | null>
) {
  const isFiltered = entries.length !== allEntries.length
  const filteredBatchRef = useRef<string[] | null>(null)
  const botIdsByBucket = useMemo(
    () => new Map([[ROOT_PROJECT_GROUP_HEADER_BUCKET, entries.map(({ id }) => id)]]),
    [entries]
  )
  const dragItemById = useMemo(
    () =>
      new Map<string, ProjectGroupHeaderDragItem>(
        // In a filtered custom tab, force all visible slots to emit so we map them back onto global ranks.
        entries.map((entry) => [
          entry.id,
          {
            parentGroupId: null,
            tabOrder: isFiltered
              ? -1
              : ((entry.kind === 'bot' ? entry.bot : entry.group).sidebarOrder ?? -1)
          }
        ])
      ),
    [entries, isFiltered]
  )
  const commitOrder = useCallback(
    (id: string, sidebarOrder: number) => {
      if (isFiltered) {
        if (sidebarOrder === 0) {
          filteredBatchRef.current = Array.from<string>({ length: entries.length })
        }
        const batch = filteredBatchRef.current
        if (!batch) {
          return
        }
        batch[sidebarOrder] = id
        if (sidebarOrder < entries.length - 1) {
          return
        }
        filteredBatchRef.current = null
        const entryById = new Map(allEntries.map((candidate) => [candidate.id, candidate]))
        const updates = mapFilteredOrderToGlobalUpdates(
          allEntries.map((candidate) => {
            const owner = candidate.kind === 'bot' ? candidate.bot : candidate.group
            return {
              id: candidate.id,
              sidebarOrder: owner.sidebarOrder,
              writable: readBotHostState(owner.hostId) === 'live'
            }
          }),
          batch
        )
        for (const update of updates) {
          const entry = entryById.get(update.id)
          if (entry) {
            saveEntrySidebarOrder(entry, update.sidebarOrder)
          }
        }
        return
      }
      const entry = entries.find((candidate) => candidate.id === id)
      if (entry) {
        saveEntrySidebarOrder(entry, sidebarOrder)
      }
    },
    [entries, allEntries, isFiltered]
  )
  const drag = useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: botIdsByBucket,
    projectGroupById: dragItemById,
    onCommitProjectGroupTabOrder: canReorder ? commitOrder : () => {},
    onWindowDrop:
      tabDropCommitRef || window.api?.ownership?.dropTarget
        ? (event, id) => {
            // Consume drops onto custom tabs before any reorder commit or window pop-out runs.
            if (tabDropCommitRef?.current?.(event, id)) {
              return true
            }
            if (!window.api?.ownership?.dropTarget) {
              return false
            }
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
              if (
                ownerWindowKeyOfWorkspace(claim.homeWorkspaceKey, claim.hostId) !==
                currentWindowKey()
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
          }
        : undefined,
    getScrollContainer: () => listRef.current
  })
  return { ...drag, offsets: canReorder ? drag.state.previewOffsetsById : undefined }
}
