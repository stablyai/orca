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
import type { BotSidebarEntryDrag } from './BotSidebarEntry'

/** Drag-reorder controller for the Bots sidebar's single root bucket. */
export function useBotSidebarReorder(
  entries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  canReorder: boolean,
  /** Only these rows drag, e.g. top-level bots without their nested helpers; defaults to every entry. */
  idsByBucket?: ReadonlyMap<string, string[]>,
  canWindowDrag = false
) {
  const botIdsByBucket = useMemo(
    () => idsByBucket ?? new Map([[ROOT_PROJECT_GROUP_HEADER_BUCKET, entries.map(({ id }) => id)]]),
    [entries, idsByBucket]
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
  const indexById = useMemo(
    () =>
      new Map(
        (botIdsByBucket.get(ROOT_PROJECT_GROUP_HEADER_BUCKET) ?? []).map((id, index) => [id, index])
      ),
    [botIdsByBucket]
  )
  /** A row outside the dragged ids (a nested helper) takes no handle. */
  const entryDrag = (entry: BotSidebarSelectionEntry): BotSidebarEntryDrag | undefined => {
    const { id } = entry
    const index = indexById.get(id)
    return index === undefined || !(canReorder || (canWindowDrag && entry.kind === 'bot'))
      ? undefined
      : {
          index,
          dragging: drag.state.draggingGroupId === id,
          settling: drag.state.draggingGroupId !== null,
          offset: canReorder ? (drag.state.previewOffsetsById?.get(id) ?? 0) : 0,
          onPointerDown: (event) => drag.onHandlePointerDown(event, id)
        }
  }
  return { ...drag, entryDrag }
}
