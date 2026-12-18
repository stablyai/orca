import { useCallback, useMemo, useRef } from 'react'
import type React from 'react'
import { toast } from 'sonner'
import { classifyWindowDropRelease, dropOutsideWindow } from '@/lib/workspace/ownership/window-drop'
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
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import type { BotSidebarEntryDrag } from './BotSidebarDragFrame'
import { getBotSidebarDragBuckets } from './bot-sidebar-drag-buckets'
import { botGroupMemberEntryKeys } from './bot-sidebar-entry-keys'
import { useBotGroupJoinDrag, type BotGroupJoinTarget } from './use-bot-group-join-drag'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'
import { botErrorMessage } from './bot-presentation'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

// A member can join another group or move to another window, but keeps its room order.
const MEMBER_DRAG_BUCKET = 'bots:group-members'

export function useBotSidebarReorder({
  rows,
  visibleEntries,
  listRef,
  canReorder,
  windowDrag,
  poppedOutEntryKeys
}: {
  rows: readonly BotSidebarSelectionEntry[]
  visibleEntries: readonly BotSidebarSelectionEntry[]
  listRef: React.RefObject<HTMLDivElement | null>
  canReorder: boolean
  windowDrag: boolean
  poppedOutEntryKeys: ReadonlySet<string>
}) {
  const draggable = useMemo(
    () =>
      rows.filter(
        (entry) =>
          !poppedOutEntryKeys.has(entry.id) && (canReorder || (windowDrag && entry.kind === 'bot'))
      ),
    [rows, canReorder, windowDrag, poppedOutEntryKeys]
  )
  const buckets = useMemo(() => getBotSidebarDragBuckets(draggable), [draggable])
  const targets = useMemo(() => {
    const groups = new Map<string, BotGroupJoinTarget>()
    for (const entry of draggable) {
      if (entry.kind === 'group') {
        groups.set(entry.id, {
          group: entry.group,
          memberIds: botGroupMemberEntryKeys(entry.group)
        })
      }
    }
    return groups
  }, [draggable])
  const onWindowDrop = useCallback(
    (event: PointerEvent, id: string) => {
      // Only a local release can commit the reorder, even when a transfer is unavailable.
      const release = classifyWindowDropRelease({
        clientX: event.clientX,
        clientY: event.clientY,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight
      })
      if (release !== 'transfer' || !windowDrag || poppedOutEntryKeys.has(id)) {
        return release !== 'local'
      }
      const entry = visibleEntries.find((candidate) => candidate.id === id)
      if (entry?.kind !== 'bot') {
        return true
      }
      dropOutsideWindow(event, (target, dropPoint) => {
        if (readBotHostState(entry.bot.hostId) !== 'live') {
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
      return true
    },
    [visibleEntries, windowDrag, poppedOutEntryKeys]
  )
  const join = useBotGroupJoinDrag({
    listRef,
    targets,
    poppedOutEntryKeys,
    onMemberWindowDrop: windowDrag ? onWindowDrop : undefined
  })
  const reorderSource = useRef<string | null>(null)
  const { holdsDrop } = join
  const commitOrder = useCallback(
    (id: string, sidebarOrder: number) => {
      const entry = draggable.find((candidate) => candidate.id === id)
      // A drop on a group consumes the gesture, even if the bot already belongs to it.
      // A disconnected server's rows keep their place; a first drop doesn't write to them.
      if (
        holdsDrop() ||
        !reorderSource.current ||
        !buckets.placeById.has(reorderSource.current) ||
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
    [buckets, draggable, holdsDrop]
  )
  const drag = useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: buckets.idsByBucket,
    projectGroupById: buckets.itemById,
    onCommitProjectGroupTabOrder: canReorder ? commitOrder : () => {},
    onWindowDrop,
    getScrollContainer: () => listRef.current
  })

  const dragFor = (
    entry: BotSidebarSelectionEntry,
    memberIndex?: number
  ): BotSidebarEntryDrag | undefined => {
    if ((!canReorder && !windowDrag) || poppedOutEntryKeys.has(entry.id)) {
      return undefined
    }
    const member = memberIndex !== undefined
    const place = member
      ? { index: memberIndex, bucket: MEMBER_DRAG_BUCKET }
      : buckets.placeById.get(entry.id)
    if (!place) {
      return undefined
    }
    return {
      ...place,
      dragging: (member ? join.draggingId : drag.state.draggingGroupId) === entry.id,
      settling: canReorder && !member && drag.state.draggingGroupId !== null,
      offset:
        !canReorder || member || join.overGroup
          ? 0
          : (drag.state.previewOffsetsById?.get(entry.id) ?? 0),
      onPointerDown: (event) => {
        if (entry.kind === 'bot' && (member || canReorder)) {
          join.begin(event, { key: entry.id, id: entry.bot.id, hostId: entry.bot.hostId }, member)
        }
        if (!member) {
          reorderSource.current = entry.id
          drag.onHandlePointerDown(event, entry.id)
        }
      }
    }
  }
  return {
    dragFor,
    draggingId: drag.state.draggingGroupId ?? join.draggingId,
    targetId: join.targetId,
    dropIndicatorY:
      canReorder && !join.overGroup && drag.state.draggingGroupId !== null
        ? drag.state.dropIndicatorY
        : null
  }
}
