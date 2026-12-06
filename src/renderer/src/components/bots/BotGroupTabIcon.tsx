import React from 'react'
import { Users } from 'lucide-react'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { useTranslate } from '@/i18n/use-translate'
import { setBotGroupMainRoom } from '@/lib/bot-group-room-main'
import { toast } from 'sonner'
import type { Bot } from '../../../../shared/bot-types'
import { botGroupMainRoomId, findBotGroupRoom } from '../../../../shared/bots/bot-group'
import { botGroupTabFaces } from '../../../../shared/bots/bot-group-face-layout'
import { BotGroupFaces } from './BotGroupFaces'
import { botGroupMainChatErrorMessage } from './bot-presentation'

/** A room tab's group members and whether this room is its group's main (default) chat. */
export function useBotGroupTabInfo(roomId: string | null): {
  members: readonly Bot[]
  hasGroup: boolean
  isMainChat: boolean
  detail: string | undefined
  mainChat: { isMain: boolean; onSetMain: () => void } | undefined
} {
  const t = useTranslate()
  const groups = useBotGroups(roomId !== null)
  const group = roomId ? findBotGroupRoom(groups, roomId)?.group : undefined
  const bots = useBots(roomId !== null)
  const members = (group?.members ?? []).flatMap(
    (member) => bots.find((bot) => bot.id === member.botId && bot.hostId === group?.hostId) ?? []
  )
  const hasGroup = group !== undefined
  const isMainChat = hasGroup && roomId !== null && botGroupMainRoomId(group) === roomId
  const memberNames = members.length > 0 ? members.map((member) => member.name).join(', ') : null
  const detail = isMainChat
    ? memberNames
      ? t('bots.groups.mainChatDetailWithMembers', 'Main chat · {{members}}', {
          members: memberNames
        })
      : t('bots.groups.mainChatDetail', 'Main chat: opens when clicking this group.')
    : (memberNames ?? undefined)
  const mainChat =
    hasGroup && roomId !== null
      ? {
          isMain: isMainChat,
          onSetMain: () => {
            setBotGroupMainRoom(roomId).catch((error: unknown) =>
              toast.error(botGroupMainChatErrorMessage(error))
            )
          }
        }
      : undefined
  return { members, hasGroup, isMainChat, detail, mainChat }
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
