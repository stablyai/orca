import { useMemo } from 'react'
import type { BotGroup } from '../../../src/shared/bots/groups/bot-group'
import type { PhoneBot } from './core/host-bots-operations'
import { mobileBotGroupFaces } from './host-bot-row-facts'
import type { ListedBotGroup } from './listed-bot-group'

/** Who is in the room, from the first frame: its own members once read, until then what another of the
 *  group's rooms or the list it was opened from says. */
export function useBotGroupRoomFaces({
  room,
  group,
  threadId,
  bots,
  botsRead,
  listed
}: {
  room: BotGroup | undefined
  /** The group as any of its rooms last gave it. */
  group: BotGroup | undefined
  threadId: string | undefined
  bots: readonly PhoneBot[]
  botsRead: boolean
  listed: ListedBotGroup | null
}) {
  const thread = threadId ? group?.threads?.find(({ id }) => id === threadId) : undefined
  const members = room?.members ?? thread?.members ?? group?.members
  const remoteMembers = group?.remoteMembers
  const listedFaces = botsRead ? undefined : listed?.faces
  return useMemo(
    () => listedFaces ?? (members ? mobileBotGroupFaces({ members, remoteMembers }, bots) : []),
    [listedFaces, members, remoteMembers, bots]
  )
}
