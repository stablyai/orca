// A bot row dropped on a group's row joins that group. A bot in no group rides the reorder drag,
// which draws its floating copy; a member's drag draws its own.
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { swallowNextClickOnDragHandle } from '@/components/sidebar/worktree-list/drag/header-drag-click-swallow'
import { useHeaderDragBodyCursor } from '@/components/sidebar/worktree-list/drag/header-drag-body-cursor'
import { hasPointerBeenReleased } from '@/components/sidebar/worktree-list/drag/header-drag-pointer-release'
import {
  isProjectGroupHeaderActionTarget,
  isProjectGroupHeaderDragHandleTarget,
  PROJECT_GROUP_HEADER_DRAG_THRESHOLD_PX
} from '@/components/sidebar/worktree-list/drag/project-group-header-drag-contract'
import {
  createSidebarDragPreview,
  updateSidebarDragPreviewPosition
} from '@/components/sidebar/worktree-list/drag/worktree-sidebar-pointer-drag-dom'
import { refreshBotGroups } from '@/lib/bot-group-list'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botGroupDropAt, type BotGroupDrop } from '../../../../shared/bots/bot-group-drop'
import { botErrorMessage } from './bot-presentation'

/** Marks a group's row as a drop target; its value is the group's row key. */
export const BOT_GROUP_DROP_TARGET_ATTR = 'data-bot-group-drop-target'

export type BotGroupJoinTarget = { group: BotGroup; memberIds: readonly string[] }
/** The dragged bot: its row key, and its id and computer for the room's roster. */
export type BotGroupJoinBot = { key: string; id: string; hostId: ExecutionHostId }
type DraggedBot = BotGroupJoinBot

type Session = {
  pointerId: number
  startX: number
  startY: number
  /** The pointer's latest position, so a scroll can measure again where it rests. */
  pointerX: number
  pointerY: number
  bot: DraggedBot
  source: HTMLElement
  /** A member's drag draws its own floating copy; a bot in no group's is the reorder drag's. */
  floating: boolean
  promoted: boolean
  preview: ReturnType<typeof createSidebarDragPreview> | null
  drop: BotGroupDrop
}

const BETWEEN: BotGroupDrop = { kind: 'between' }

const sameDrop = (left: BotGroupDrop, right: BotGroupDrop): boolean =>
  left.kind === right.kind &&
  (left.kind === 'between' || (right.kind !== 'between' && left.groupId === right.groupId))

/** Adds the bot to the group's room, as Manage members would: its whole roster plus this bot. */
export async function joinBotGroup(group: BotGroup, botId: string): Promise<void> {
  try {
    await callBotGroupRpc(group, 'bots.groups.update', {
      groupId: group.id,
      revision: group.revision,
      botIds: [...group.members.map((member) => member.botId), botId]
    })
    await refreshBotGroups()
  } catch (error) {
    toast.error(botErrorMessage(error))
  }
}

export type BotGroupJoinDrag = {
  /** The group row a drop would join; it takes the drop highlight. */
  targetId: string | null
  /** The pointer is on a group's row: the reorder drag shows no gap and never commits. */
  overGroup: boolean
  /** The member row whose floating copy is out. */
  draggingId: string | null
  begin: (event: React.PointerEvent<HTMLElement>, bot: DraggedBot, floating: boolean) => void
  /** Whether the drop that just ended landed on a group's row, so its reorder must not commit. */
  holdsDrop: () => boolean
}

export function useBotGroupJoinDrag({
  listRef,
  targets,
  poppedOutEntryKeys,
  onMemberWindowDrop
}: {
  listRef: React.RefObject<HTMLElement | null>
  /** Each listed group by row key. */
  targets: ReadonlyMap<string, BotGroupJoinTarget>
  poppedOutEntryKeys: ReadonlySet<string>
  onMemberWindowDrop?: (event: PointerEvent, id: string) => boolean
}): BotGroupJoinDrag {
  const [drop, setDrop] = useState<BotGroupDrop>(BETWEEN)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  // A press arms the window listeners below; a promoted move makes it a drag.
  const [armed, setArmed] = useState(false)
  const sessionRef = useRef<Session | null>(null)
  const heldRef = useRef(false)
  const targetsRef = useRef(targets)
  useEffect(() => {
    targetsRef.current = targets
  })
  useHeaderDragBodyCursor(draggingId !== null)

  // Measures where the pointer rests now: on each move, on a scroll under a still pointer, and at
  // release, so a drop joins only the group row that is under the pointer.
  const track = useCallback(
    (session: Session): void => {
      const list = listRef.current
      const rows = [
        ...(list?.querySelectorAll<HTMLElement>(`[${BOT_GROUP_DROP_TARGET_ATTR}]`) ?? [])
      ].flatMap((element) => {
        const groupId = element.getAttribute(BOT_GROUP_DROP_TARGET_ATTR) ?? ''
        const target = targetsRef.current.get(groupId)
        const { left, right, top, bottom } = element.getBoundingClientRect()
        return target
          ? [
              {
                groupId,
                hostId: target.group.hostId,
                memberIds: target.memberIds,
                left,
                right,
                top,
                bottom
              }
            ]
          : []
      })
      // The list may extend past the window. A window drop must never also join a clipped row.
      const bounds = list?.getBoundingClientRect()
      const next = bounds
        ? botGroupDropAt(
            { x: session.pointerX, y: session.pointerY },
            {
              left: Math.max(0, bounds.left),
              right: Math.min(window.innerWidth, bounds.right),
              top: Math.max(0, bounds.top),
              bottom: Math.min(window.innerHeight, bounds.bottom)
            },
            rows,
            { id: session.bot.key, hostId: session.bot.hostId }
          )
        : BETWEEN
      session.drop = next
      heldRef.current = next.kind !== 'between'
      setDrop((current) => (sameDrop(current, next) ? current : next))
    },
    [listRef]
  )

  const end = useCallback((commit: boolean) => {
    const session = sessionRef.current
    sessionRef.current = null
    setArmed(false)
    setDrop(BETWEEN)
    setDraggingId(null)
    if (!session?.promoted) {
      return
    }
    session.preview?.preview.remove()
    if (session.floating) {
      swallowNextClickOnDragHandle(session.source)
    }
    // Held while the pointer was on a group's row; the reorder drag may commit from its own
    // pointerup after this one, so the hold lasts through this turn.
    setTimeout(() => {
      heldRef.current = false
    }, 0)
    if (!commit || session.drop.kind !== 'join') {
      return
    }
    const target = targetsRef.current.get(session.drop.groupId)
    if (target) {
      void joinBotGroup(target.group, session.bot.id)
    }
  }, [])

  const begin = useCallback(
    (event: React.PointerEvent<HTMLElement>, bot: DraggedBot, floating: boolean) => {
      if (
        event.button !== 0 ||
        !isProjectGroupHeaderDragHandleTarget(event.target, event.currentTarget) ||
        isProjectGroupHeaderActionTarget(event.target, event.currentTarget)
      ) {
        return
      }
      end(false)
      sessionRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        pointerX: event.clientX,
        pointerY: event.clientY,
        bot,
        source: event.currentTarget,
        floating,
        promoted: false,
        preview: null,
        drop: BETWEEN
      }
      setArmed(true)
    },
    [end]
  )

  useEffect(() => {
    if (!armed) {
      return
    }
    const onMove = (move: PointerEvent): void => {
      const session = sessionRef.current
      if (!session || move.pointerId !== session.pointerId) {
        return
      }
      // A release or a new window's claim can land before these listeners do.
      if (hasPointerBeenReleased(move) || poppedOutEntryKeys.has(session.bot.key)) {
        end(false)
        return
      }
      if (!session.promoted) {
        const dx = move.clientX - session.startX
        const dy = move.clientY - session.startY
        const threshold = PROJECT_GROUP_HEADER_DRAG_THRESHOLD_PX
        if (dx * dx + dy * dy < threshold * threshold) {
          return
        }
        session.promoted = true
        if (session.floating) {
          // As the reorder drag does: the row keeps the pointer, so the drop's click lands on it.
          try {
            session.source.setPointerCapture(session.pointerId)
          } catch {}
          session.preview = createSidebarDragPreview({
            sourceRow: session.source,
            pointerX: move.clientX,
            pointerY: move.clientY,
            draggedCount: 1
          })
          setDraggingId(session.bot.key)
        }
      }
      if (session.preview) {
        updateSidebarDragPreviewPosition({
          ...session.preview,
          pointerX: move.clientX,
          pointerY: move.clientY
        })
      }
      session.pointerX = move.clientX
      session.pointerY = move.clientY
      track(session)
    }
    const onUp = (up: PointerEvent): void => {
      const session = sessionRef.current
      if (!session || up.pointerId !== session.pointerId) {
        return
      }
      // The header drag already handles window drops for top-level bots.
      if (session.promoted && session.floating && onMemberWindowDrop?.(up, session.bot.key)) {
        end(false)
        return
      }
      if (session.promoted) {
        session.pointerX = up.clientX
        session.pointerY = up.clientY
        track(session)
      }
      end(!poppedOutEntryKeys.has(session.bot.key))
    }
    // Rows move under a still pointer while the list scrolls (wheel or the reorder's autoscroll).
    const list = listRef.current
    const onScroll = (): void => {
      const session = sessionRef.current
      if (session?.promoted) {
        track(session)
      }
    }
    // Only the dragging pointer's cancel ends the drag; another finger or pen leaves it running.
    const onPointerCancel = (cancel: PointerEvent): void => {
      if (cancel.pointerId === sessionRef.current?.pointerId) {
        end(false)
      }
    }
    const onBlur = (): void => end(false)
    const onKeyDown = (key: KeyboardEvent): void => {
      if (key.key === 'Escape') {
        end(false)
      }
    }
    window.addEventListener('pointermove', onMove)
    // Resolve the join before the reorder listener, even after a window change rebinds this effect.
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onBlur)
    list?.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onBlur)
      list?.removeEventListener('scroll', onScroll)
    }
  }, [armed, end, track, listRef, poppedOutEntryKeys, onMemberWindowDrop])

  // A drag torn down mid-flight takes its floating copy with it.
  useEffect(() => () => sessionRef.current?.preview?.preview.remove(), [])
  const holdsDrop = useCallback(() => heldRef.current, [])

  return {
    targetId: drop.kind === 'join' ? drop.groupId : null,
    overGroup: drop.kind !== 'between',
    draggingId,
    begin,
    holdsDrop
  }
}
