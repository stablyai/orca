import React from 'react'
import { Users } from 'lucide-react'
import type { Translate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import { isBotGroupThreadId, type BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { botGroupMemberBots } from '../../../../../shared/bots/groups/bot-group-roster'
import { botGroupTabFaces } from '../../../../../shared/bots/groups/bot-group-face-layout'
import { BotGroupFaces } from './BotGroupFaces'

const EMPTY_ROOM_INFO: {
  members: readonly Bot[]
  label: string
  group: BotGroup | null
  threadId: string | undefined
} = {
  members: [],
  label: '',
  group: null,
  threadId: undefined
}

function findRoomForTab(
  groups: readonly BotGroup[],
  roomId: string,
  t: Translate
): { group: BotGroup; threadId: string | undefined; label: string } | null {
  for (const group of groups) {
    if (group.id === roomId) {
      return { group, threadId: undefined, label: group.name }
    }
    const thread = group.threads?.find((entry) => entry.id === roomId)
    if (thread) {
      return {
        group,
        threadId: thread.id,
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
): {
  members: readonly Bot[]
  label: string
  group: BotGroup | null
  threadId: string | undefined
} {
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
  return { members, label, group: found?.group ?? null, threadId: found?.threadId }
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
