import React from 'react'
import { Users } from 'lucide-react'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import type { Bot } from '../../../../shared/bot-types'
import { botGroupMainRoomId, findBotGroupRoom } from '../../../../shared/bots/bot-group'
import { botGroupTabFaces } from '../../../../shared/bots/bot-group-face-layout'
import { BotGroupFaces } from './BotGroupFaces'

/** A room tab's group members and whether this room is its group's main (default) chat. */
export function useBotGroupTabInfo(roomId: string | null): {
  members: readonly Bot[]
  hasGroup: boolean
  isMainChat: boolean
} {
  const groups = useBotGroups(roomId !== null)
  const group = roomId ? findBotGroupRoom(groups, roomId)?.group : undefined
  const bots = useBots(roomId !== null)
  const members = (group?.members ?? []).flatMap(
    (member) => bots.find((bot) => bot.id === member.botId && bot.hostId === group?.hostId) ?? []
  )
  return {
    members,
    hasGroup: group !== undefined,
    isMainChat: group !== undefined && roomId !== null && botGroupMainRoomId(group) === roomId
  }
}

/** A room tab's group members, the original room's or a thread's, as loaded; none for any
 *  other tab. */
export function useBotGroupTabMembers(roomId: string | null): readonly Bot[] {
  return useBotGroupTabInfo(roomId).members
}

/** A group room tab's icon: its first two members' faces. The tab names everyone. */
export function BotGroupTabIcon({ members }: { members: readonly Bot[] }): React.JSX.Element {
  // Until the group and its bots load, the generic group glyph holds the slot.
  if (members.length === 0) {
    return <Users className="size-3" />
  }
  return (
    <BotGroupFaces
      faces={botGroupTabFaces(members, (bot) => bot.id)}
      className={members.length > 1 ? 'h-3 w-5' : 'size-3'}
    />
  )
}
