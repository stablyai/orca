import React from 'react'
import { Users } from 'lucide-react'
import type { Translate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import { isBotGroupThreadId, type BotGroup } from '../../../../shared/bots/bot-group'
import { botGroupMemberBots } from '../../../../shared/bots/bot-group-roster'
import { botGroupTabFaces } from '../../../../shared/bots/bot-group-face-layout'
import { BotGroupFaces } from './BotGroupFaces'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { BotTabUnreadDot } from './BotMessageBadge'

type RoomTabInfo = { members: readonly Bot[]; label: string; icon?: React.ReactNode }

const EMPTY_ROOM_INFO: RoomTabInfo = {
  members: [],
  label: ''
}

function findRoomForTab(
  groups: readonly BotGroup[],
  roomId: string,
  t: Translate
): { group: BotGroup; label: string } | null {
  for (const group of groups) {
    if (group.id === roomId) {
      return { group, label: group.name }
    }
    const thread = group.threads?.find((entry) => entry.id === roomId)
    if (thread) {
      return {
        group,
        label: thread.title ?? t('bots.groups.newThreadTab', 'New thread')
      }
    }
  }
  return null
}

/** A room tab's group members and live label, the original room's or a thread's, as loaded; empty for any
 *  other tab. */
export function useBotGroupTabInfo(
  roomId: string | null,
  fallbackLabel: string,
  t: Translate
): RoomTabInfo {
  const groups = useBotGroups(roomId !== null)
  const bots = useBots(roomId !== null)
  if (roomId === null) {
    return EMPTY_ROOM_INFO
  }
  const found = findRoomForTab(groups, roomId, t)
  const members = found ? botGroupMemberBots(found.group, bots) : []
  const label =
    found?.label ??
    (fallbackLabel ||
      (isBotGroupThreadId(roomId) ? t('bots.groups.newThreadTab', 'New thread') : ''))
  const icon = (
    <span className="relative inline-flex">
      <BotGroupTabIcon members={members} />
      {found && <BotTabUnreadDot row={botSidebarEntryKey(found.group)} room={roomId} />}
    </span>
  )
  return { members, label, icon }
}

/** A group room tab's icon: its first two members' faces. The tab names everyone. */
export function BotGroupTabIcon({ members }: { members: readonly Bot[] }): React.JSX.Element {
  // Until the group and its bots load, the generic group glyph holds the slot.
  if (members.length === 0) {
    return <Users className="size-3" />
  }
  return (
    <BotGroupFaces
      faces={botGroupTabFaces(members, botRefKey)}
      className={members.length > 1 ? 'h-3 w-5' : 'size-3'}
    />
  )
}
