// A bot's group rooms whose member session works now, read from the host status feed: the room
// lists those sessions, so the bot's own row would not see its turn otherwise.
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { botTarget } from '@/lib/bot-hosts'
import { useBotGroups } from '@/lib/bot-group-list'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotGroupWorkingRoom } from '../../../../shared/bots/bot-row-line'

type Room = { sessionId: string; roomName: string }

/** Each room of each group the bot is a member of, the original room and its threads, by the
 *  bot's own session there. */
function memberRooms(groups: readonly BotGroup[], botId: string): readonly Room[] {
  return groups.flatMap((group) =>
    [group, ...(group.threads ?? [])].flatMap((room, index) => {
      const member = room.members.find((candidate) => candidate.botId === botId)
      const name =
        index === 0 ? group.name : 'title' in room && room.title ? room.title : group.name
      return member ? [{ sessionId: member.sessionId, roomName: name }] : []
    })
  )
}

/** The bot's group member sessions that are working, newest first; none while paused or unlisted. */
export function useBotGroupWorking(bot: Bot | null): readonly BotGroupWorkingRoom[] {
  const read = bot !== null && !bot.paused
  const groups = useBotGroups(read)
  const rooms = useMemo(
    () => (bot !== null && read ? memberRooms(groups, bot.id) : []),
    [read, groups, bot]
  )
  const target = useMemo(() => (bot ? botTarget(bot) : null), [bot])
  const feed = useMemo(
    () => (target ? getStructuredAgentSessionStatusFeed(target) : null),
    [target]
  )
  useEffect(() => feed?.activate(), [feed])
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubscribes = (feed ? rooms : []).map((room) =>
        feed!.subscribeSession(room.sessionId, listener)
      )
      return () => unsubscribes.forEach((unsubscribe) => unsubscribe())
    },
    [feed, rooms]
  )
  // JSON keeps a room name whole: names may hold any character. A joined key is a stable snapshot.
  const key = useSyncExternalStore(
    subscribe,
    () =>
      JSON.stringify(
        rooms
          .flatMap((room) => {
            const summary = feed?.getSnapshot().get(room.sessionId)
            return summary?.status === 'working'
              ? [
                  {
                    roomName: room.roomName,
                    at: summary.updatedAt ?? null,
                    ...(summary.toolName ? { text: summary.toolName } : {})
                  }
                ]
              : []
          })
          .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
      ),
    () => '[]'
  )
  return useMemo(() => JSON.parse(key) as BotGroupWorkingRoom[], [key])
}
