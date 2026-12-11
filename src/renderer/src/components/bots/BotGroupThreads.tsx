import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { flashRoomPaneRim } from '@/components/terminal-pane/input/focus/focused-pane-rim-flash'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import {
  BotGroupRoomUnavailableError,
  openBotGroupRoom,
  selectActiveBotGroupRoomId
} from '@/lib/bot-group-catalog'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { botGroupRoomUnread } from '@/lib/bot-group-room-unread'
import { cn } from '@/lib/class-names'
import { useNow } from '@/lib/window-activity/use-now'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import type { AppState } from '@/store/types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  resolveBotGroupRoomAt,
  splitBotGroupRooms,
  type BotGroupRoomItem,
  type BotGroupRoomSplit
} from '../../../../shared/bots/bot-group-rooms'
import {
  botGroupRoomMembersOf,
  botGroupStatus,
  resolveBotGroupRoomStatus,
  type BotGroupDot,
  type BotGroupRoomStatus
} from '../../../../shared/bots/bot-group-status'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotChatRowEnd } from './BotChatRowControls'
import { BotSidebarOlderToggle } from './BotSidebarOlderChats'
import { useListHold } from './use-bot-sidebar-older-chats'

const OLDER_TOGGLE_KEY = '\u0000older-toggle'

type BotGroupRoomRowItem = BotGroupRoomItem & {
  title: string
  tabLabel: string
  unread: boolean
}

type HeldRoomOrder = {
  groupId: string
  visibleIds: readonly string[]
  olderIds: readonly string[]
}

const createRoomLiveStatusesSelector = () =>
  createAgentStatusEpochSelector(
    (state: AppState, group: Pick<BotGroup, 'id' | 'members' | 'threads'>) => {
      const now = Date.now()
      const byRoomId = new Map<string, BotGroupDot>()
      const roomIds = [group.id, ...(group.threads ?? []).map((thread) => thread.id)]
      for (const roomId of roomIds) {
        const members = botGroupRoomMembersOf(group, roomId)
        byRoomId.set(roomId, botGroupStatus({ members }, state.agentStatusByPaneKey, now))
      }
      return byRoomId
    }
  )

/** Reports a group or room open failure without duplicating notices already shown by a blocked path. */
export function reportBotGroupOpenError(error: unknown): void {
  if (error instanceof BotGroupRoomUnavailableError) {
    if (!error.userNotified) {
      toast.error(error.message)
    }
    return
  }
  toast.error(error instanceof Error ? error.message : String(error))
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

function applyHeldRoomOrder(
  rooms: readonly BotGroupRoomRowItem[],
  liveSplit: BotGroupRoomSplit<BotGroupRoomRowItem>,
  heldOrder: HeldRoomOrder,
  frontRoomId: string | null
): BotGroupRoomSplit<BotGroupRoomRowItem> {
  if (!liveSplit.hasThreads) {
    return liveSplit
  }
  const byId = new Map(rooms.map((room) => [room.id, room]))
  const placed = new Set<string>()
  const visible: BotGroupRoomRowItem[] = []
  const older: BotGroupRoomRowItem[] = []
  for (const id of heldOrder.visibleIds) {
    const room = byId.get(id)
    if (room) {
      visible.push(room)
      placed.add(id)
    }
  }
  for (const id of heldOrder.olderIds) {
    const room = byId.get(id)
    if (room) {
      // The foreground room is always directly visible even while list order is held.
      if (id === frontRoomId) {
        visible.push(room)
      } else {
        older.push(room)
      }
      placed.add(id)
    }
  }
  for (const room of liveSplit.visible) {
    if (!placed.has(room.id)) {
      visible.push(room)
      placed.add(room.id)
    }
  }
  for (const room of liveSplit.older) {
    if (!placed.has(room.id)) {
      older.push(room)
      placed.add(room.id)
    }
  }
  return { hasThreads: true, visible, older }
}

function roomStatusLabel(t: Translate, status: BotGroupRoomStatus): string | null {
  switch (status) {
    case 'permission':
      return t('bots.chats.waiting', 'Waiting for you')
    case 'working':
      return t('workspace.activity.working', 'Working')
    case 'unread':
      return t('bots.chats.unread', 'Unread')
    case 'idle':
      return null
  }
}

/** A group's rooms under its sidebar card: Main fixed first, up to 5 active threads newest-first,
 *  and remaining threads folded under "Show N older". */
export function BotGroupThreads({
  group,
  isGroupForeground,
  onOpen
}: {
  group: BotGroup
  isGroupForeground: boolean
  onOpen: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const now = useNow(60_000)
  const [showOlder, setShowOlder] = useState(false)
  const [selectLiveStatuses] = useState(createRoomLiveStatusesSelector)
  const liveByRoomId = useAppStore((state) => selectLiveStatuses(state, group))
  const roomIds = useMemo(
    () => [group.id, ...(group.threads ?? []).map((thread) => thread.id)],
    [group.id, group.threads]
  )
  const unreadFlags = useAppStore(
    useShallow((state) => roomIds.map((roomId) => botGroupRoomUnread(roomId, state, group)))
  )
  const homeKey = useMemo(
    () => folderWorkspaceKey(group.folderWorkspaceId),
    [group.folderWorkspaceId]
  )
  const frontRoomId = useAppStore((state) => {
    if (!isGroupForeground) {
      return null
    }
    const activeKey = state.activeWorkspaceKey ?? state.activeWorktreeId
    if (!activeKey || physicalWorkspaceOf(activeKey) !== homeKey) {
      return null
    }
    return selectActiveBotGroupRoomId(state)
  })
  const rooms = useMemo<BotGroupRoomRowItem[]>(() => {
    const unreadByRoomId = new Map(roomIds.map((roomId, index) => [roomId, unreadFlags[index]!]))
    const mainUnread = unreadByRoomId.get(group.id) ?? false
    const mainItem: BotGroupRoomRowItem = {
      id: group.id,
      isMain: true,
      at: resolveBotGroupRoomAt(group, group.id),
      status: resolveBotGroupRoomStatus(liveByRoomId.get(group.id) ?? null, mainUnread),
      title: t('bots.groups.mainRow', 'Main'),
      tabLabel: botGroupRoomLabel(group, undefined),
      unread: mainUnread
    }
    const threadItems = (group.threads ?? []).map<BotGroupRoomRowItem>((thread) => {
      const unread = unreadByRoomId.get(thread.id) ?? false
      const title = thread.title?.trim()
        ? thread.title
        : t('bots.groups.newThreadTab', 'New thread')
      return {
        id: thread.id,
        isMain: false,
        at: resolveBotGroupRoomAt(group, thread.id),
        status: resolveBotGroupRoomStatus(liveByRoomId.get(thread.id) ?? null, unread),
        title,
        tabLabel: botGroupRoomLabel(group, thread.id),
        unread
      }
    })
    return [mainItem, ...threadItems]
  }, [group, roomIds, unreadFlags, liveByRoomId, t])

  const liveSplit = useMemo(
    () => splitBotGroupRooms(rooms, now, frontRoomId),
    [rooms, now, frontRoomId]
  )
  const { held, ref: holdRef, handlers: holdHandlers } = useListHold()
  const [committedOrder, setCommittedOrder] = useState<HeldRoomOrder | null>(null)
  const liveVisibleIds = useMemo(
    () => liveSplit.visible.map((room) => room.id),
    [liveSplit.visible]
  )
  const liveOlderIds = useMemo(() => liveSplit.older.map((room) => room.id), [liveSplit.older])

  useLayoutEffect(() => {
    if (!held || committedOrder === null || committedOrder.groupId !== group.id) {
      if (
        committedOrder === null ||
        committedOrder.groupId !== group.id ||
        !sameIds(committedOrder.visibleIds, liveVisibleIds) ||
        !sameIds(committedOrder.olderIds, liveOlderIds)
      ) {
        setCommittedOrder({
          groupId: group.id,
          visibleIds: liveVisibleIds,
          olderIds: liveOlderIds
        })
      }
    }
  }, [held, committedOrder, group.id, liveVisibleIds, liveOlderIds])

  const { hasThreads, visible, older } = useMemo(() => {
    if (!held || committedOrder === null || committedOrder.groupId !== group.id) {
      return liveSplit
    }
    return applyHeldRoomOrder(rooms, liveSplit, committedOrder, frontRoomId)
  }, [held, committedOrder, group.id, rooms, liveSplit, frontRoomId])

  const focusedOlderRoomRef = useRef<string | null>(null)
  const olderRoomIdsRef = useRef<ReadonlySet<string>>(new Set())
  useLayoutEffect(() => {
    const ids = new Set(older.map((room) => room.id))
    if (focusedOlderRoomRef.current !== null && !ids.has(focusedOlderRoomRef.current)) {
      focusedOlderRoomRef.current = null
    }
    olderRoomIdsRef.current = ids
  }, [older])

  const olderFocused = useCallback((): boolean => {
    const active = document.activeElement
    if (!active || active === document.body) {
      return false
    }
    const owned = [
      ...(holdRef.current?.querySelectorAll('[data-bot-group-older-room]') ?? [])
    ].some((row) => row.contains(active))
    const focusedId = focusedOlderRoomRef.current
    return owned || (focusedId !== null && olderRoomIdsRef.current.has(focusedId))
  }, [holdRef])

  const toggleLeftWithFocus = useRef(false)
  const markToggleLeftWithFocus = useCallback(() => {
    toggleLeftWithFocus.current = true
  }, [])
  useLayoutEffect(() => {
    if (!toggleLeftWithFocus.current) {
      return
    }
    toggleLeftWithFocus.current = false
    if (document.activeElement === null || document.activeElement === document.body) {
      const rows = [
        ...(holdRef.current?.querySelectorAll<HTMLElement>('[data-bot-group-room]') ?? [])
      ]
      rows.at(-1)?.focus()
    }
  }, [older.length, holdRef])

  if (!hasThreads) {
    return null
  }

  const renderRoomRow = (room: BotGroupRoomRowItem, isOlder: boolean): React.JSX.Element => {
    const isCurrent = isGroupForeground && frontRoomId === room.id
    const age =
      typeof room.at === 'number' && Number.isFinite(room.at)
        ? formatUiShortTimeAgo(room.at, intlLocale, now)
        : null
    const statusLabel = roomStatusLabel(t, room.status)
    const ariaLabel = [room.title, statusLabel, age].filter(Boolean).join(' · ')
    const pressRow = (event: { detail?: number; repeat?: boolean }): void => {
      if ((event.detail !== undefined && event.detail > 1) || event.repeat) {
        return
      }
      if (isCurrent) {
        const frontTab = selectFrontTab(useAppStore.getState())
        if (frontTab?.contentType === 'room' && frontTab.entityId === room.id) {
          flashRoomPaneRim(frontTab.id)
        }
      }
      void openBotGroupRoom(group, room.id, room.tabLabel)
        .then((opened) => {
          if (opened) {
            onOpen()
          }
        })
        .catch(reportBotGroupOpenError)
    }

    return (
      <button
        key={room.id}
        type="button"
        data-bot-group-room={room.id}
        data-bot-group-older-room={isOlder ? '' : undefined}
        aria-label={ariaLabel}
        aria-current={isCurrent ? 'true' : undefined}
        title={room.title}
        className={cn(
          'group/bot-chat flex h-6 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md pr-0.5 pl-1 text-left text-xs text-muted-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-[3px] focus-visible:ring-ring/50',
          isCurrent && 'bg-sidebar-accent'
        )}
        onFocus={
          isOlder
            ? () => {
                focusedOlderRoomRef.current = room.id
              }
            : undefined
        }
        onBlur={
          isOlder
            ? () => {
                focusedOlderRoomRef.current = null
              }
            : undefined
        }
        onClick={pressRow}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            pressRow(event)
          }
        }}
      >
        <BotGroupRoomStatusSlot status={room.status} isMain={room.isMain} />
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-foreground',
            (isCurrent || room.unread) && 'font-semibold'
          )}
        >
          {room.title}
        </span>
        <BotChatRowEnd text={age} fold={null} menu={null} className="max-w-[60%]" />
      </button>
    )
  }

  // One keyed list, toggle included, so a room moving between visible and older keeps its DOM node.
  const rows = [
    ...visible.map((room) => renderRoomRow(room, false)),
    ...(older.length > 0
      ? [
          <BotSidebarOlderToggle
            key={OLDER_TOGGLE_KEY}
            count={older.length}
            open={showOlder}
            onToggle={() => setShowOlder((open) => !open)}
            onRemovedWithFocus={markToggleLeftWithFocus}
            olderFocused={olderFocused}
          />
        ]
      : []),
    ...(older.length > 0 && showOlder ? older.map((room) => renderRoomRow(room, true)) : [])
  ]

  return (
    <div ref={holdRef} className="contents" {...holdHandlers}>
      {rows}
    </div>
  )
}

function BotGroupRoomStatusSlot({
  status,
  isMain
}: {
  status: BotGroupRoomStatus
  isMain: boolean
}): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="flex size-3 shrink-0 items-center justify-center"
      data-room-status={status}
    >
      {status === 'permission' ? (
        <span className="block size-[7px] rounded-full bg-agent-question" />
      ) : status === 'working' ? (
        <AgentWorkingSpinner size={10} />
      ) : status === 'unread' ? (
        <span className="block size-1.5 rounded-full bg-unread" />
      ) : isMain ? (
        <span className="text-[11px] leading-none text-muted-foreground">#</span>
      ) : null}
    </span>
  )
}
