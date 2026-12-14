import { useCallback, useMemo, useRef } from 'react'
import type React from 'react'
import { toast } from 'sonner'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import type { BotSidebarEntryDrag } from './BotSidebarEntry'
import { getBotSidebarDragBuckets } from './bot-sidebar-drag-buckets'
import { botGroupMemberEntryKeys } from './bot-sidebar-entry-keys'
import { useBotGroupJoinDrag, type BotGroupJoinTarget } from './use-bot-group-join-drag'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'
import { botErrorMessage } from './bot-presentation'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

// A member keeps its room order and can only join another group.
const MEMBER_DRAG_BUCKET = 'bots:group-members'

export function useBotSidebarReorder(
  entries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  enabled: boolean,
  poppedOutEntryKeys: ReadonlySet<string>
) {
  const draggable = useMemo(
    () => (enabled ? entries.filter((entry) => !poppedOutEntryKeys.has(entry.id)) : []),
    [entries, enabled, poppedOutEntryKeys]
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
  const join = useBotGroupJoinDrag({ listRef, targets, poppedOutEntryKeys })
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
    onCommitProjectGroupTabOrder: commitOrder,
    getScrollContainer: () => listRef.current
  })

  const dragFor = (
    entry: BotSidebarSelectionEntry,
    memberIndex?: number
  ): BotSidebarEntryDrag | undefined => {
    if (!enabled || poppedOutEntryKeys.has(entry.id)) {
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
      settling: !member && drag.state.draggingGroupId !== null,
      offset: member || join.overGroup ? 0 : (drag.state.previewOffsetsById?.get(entry.id) ?? 0),
      onPointerDown: (event) => {
        if (entry.kind === 'bot') {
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
      !join.overGroup && drag.state.draggingGroupId !== null ? drag.state.dropIndicatorY : null
  }
}
