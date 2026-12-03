import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useReducer,
  useRef,
  useState
} from 'react'
import { isBotAgent } from '../../../src/shared/bot-types'
import { AppState } from 'react-native'
import {
  botGroupRoomRowTurns,
  botGroupRoomTimeline
} from '../../../src/shared/bots/bot-group-room-order'
import {
  botGroupReplyRefresh,
  reduceBotGroupTranscript,
  type BotGroupTranscript,
  type BotGroupTranscriptAction
} from '../../../src/shared/bots/bot-group-transcript'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { groupRead } from './bot-group-operations'
import { hostBotsKey, readHostBots } from './host-bots-read'
import type { BotGroupRoomPlace } from './bot-group-room-host'
import type { PhoneBot } from './host-bots-operations'
import { startHostBotRefresh } from './host-bot-refresh'
import {
  botChangeBotIds,
  botChangeConcerns,
  botGroupRoomConcerned,
  type BotChangeKind,
  type BotChangeScope
} from '../../../src/shared/bots/bot-change-scope'
const ROOM_KINDS: readonly BotChangeKind[] = ['groups', 'bot']
const ITEM_KINDS: readonly BotChangeKind[] = ['items', 'workers']
// A chat starting or ending a wait on the owner: what a member's asks are read from.
const ASK_KINDS: readonly BotChangeKind[] = ['chats', 'status']

/** Bumps for the group's Items list to read again: `rooms` its rooms, `all` every member's items,
 *  `bots` one member's; `asks` the same for members' chats alone, which change too often to re-read
 *  their items with. */
export type BotGroupItemReads = {
  rooms: number
  all: number
  bots: Readonly<Record<string, number>>
  asks: { all: number; bots: Readonly<Record<string, number>> }
}

/** Who a change names among the members: every one (null), or some. */
function namedMembers(
  changed: BotChangeScope | undefined,
  kinds: readonly BotChangeKind[],
  memberIds: readonly string[]
): readonly string[] | null {
  if (!botChangeConcerns(changed, { kinds })) {
    return []
  }
  const named = botChangeBotIds(changed, kinds)
  return named === null ? null : named.filter((id) => memberIds.includes(id))
}

function sameCounts(
  left: Readonly<Record<string, number>>,
  right: Readonly<Record<string, number>>
): boolean {
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key])
}

function bumpEach(
  counts: Readonly<Record<string, number>>,
  ids: readonly string[]
): Readonly<Record<string, number>> {
  const next = { ...counts }
  ids.forEach((id) => {
    next[id] = (next[id] ?? 0) + 1
  })
  return next
}

type RoomTranscript = { threadId: string | undefined; data: BotGroupTranscript | null }

// A page lands on the room it was read for; another room's page replaces it. A send, older page or
// Replies change that answers after the owner left its room has nothing to land on.
function reduceRoomTranscript(
  current: RoomTranscript,
  { threadId, action }: { threadId: string | undefined; action: BotGroupTranscriptAction }
): RoomTranscript {
  if (current.threadId !== threadId && action.kind !== 'recent') {
    return current
  }
  return {
    threadId,
    data: reduceBotGroupTranscript(current.threadId === threadId ? current.data : null, action)
  }
}

/** One room's transcript, the original room's or a thread's; `group` is the last group read in
 *  any room, so the room's name and threads stay while another room loads. */
export function useMobileBotGroupTranscript(
  client: RpcClient,
  place: BotGroupRoomPlace,
  threadId: string | undefined,
  visible: boolean,
  setError: (message: string | null) => void
) {
  const { groupId } = place
  const hostKey = hostBotsKey(place.pairedHostId, place.executionHost)
  const relayed =
    place.executionHost !== undefined && place.executionHost !== LOCAL_EXECUTION_HOST_ID
  const [room, dispatch] = useReducer(reduceRoomTranscript, { threadId, data: null })
  const earlierReads = useRef(0)
  const data = room.threadId === threadId ? room.data : null
  const replyRefresh = useEffectEvent((id: string, thread: string | undefined) =>
    botGroupReplyRefresh(data, id, thread)
  )
  const apply = useCallback(
    (action: BotGroupTranscriptAction) => dispatch({ threadId, action }),
    [threadId]
  )
  const [bots, setBots] = useState<PhoneBot[]>([])
  const [needsYou, setNeedsYou] = useState<Readonly<Record<string, number>>>({})
  const [itemReads, setItemReads] = useState<BotGroupItemReads>({
    rooms: 0,
    all: 0,
    bots: {},
    asks: { all: 0, bots: {} }
  })
  // The members the Items drawer reads, which it sets from the group list: a thread room's own read
  // lists only the thread's members.
  const itemMemberIds = useRef<readonly string[]>([])
  const refreshRef = useRef<() => void>(() => {})
  useEffect(() => {
    if (!visible) {
      return
    }
    let closed = false
    let reading = false
    let pendingRoster = false
    let pendingRead = false
    let rosterLoaded = false
    let loadedBotIds: ReadonlySet<string> = new Set()
    let lastRecentJson = ''
    const runRead = (includeRoster: boolean): void => {
      if (reading) {
        pendingRead = true
        pendingRoster ||= includeRoster
        return
      }
      reading = true
      const fetchRoster = includeRoster || !rosterLoaded
      void Promise.all([
        groupRead.request(client, {
          groupId,
          threadId,
          replyRefresh: replyRefresh(groupId, threadId),
          includeReplies: true
        }),
        fetchRoster ? readHostBots(client, hostKey) : Promise.resolve(null)
      ])
        .then(([reply, botsRead]) => {
          if (closed) {
            return
          }
          const page = groupRead.interpret(reply)
          const recent = { kind: 'recent', page, loadingEarlier: earlierReads.current > 0 } as const
          const recentJson = relayed ? JSON.stringify(recent) : ''
          if (!relayed || fetchRoster || recentJson !== lastRecentJson) {
            apply(recent)
          }
          lastRecentJson = recentJson
          if (botsRead?.kind === 'bots') {
            rosterLoaded = true
            loadedBotIds = new Set(botsRead.bots.map((bot) => bot.id))
            setBots(botsRead.bots)
            setNeedsYou((last) => (sameCounts(last, botsRead.needsYou) ? last : botsRead.needsYou))
          } else if (
            relayed &&
            !fetchRoster &&
            page.group.members.some((member) => !loadedBotIds.has(member.botId))
          ) {
            // Re-fetch the server roster when a new member appears; failed reads retry on the next poll tick.
            pendingRead = true
            pendingRoster = true
          }
        })
        .catch((error: unknown) => !closed && setError(String(error)))
        .finally(() => {
          reading = false
          if (pendingRead && !closed) {
            const nextRoster = pendingRoster
            pendingRead = false
            pendingRoster = false
            runRead(nextRoster)
          }
        })
    }
    const refresh = (changed?: BotChangeScope) => {
      if (!relayed) {
        const rooms = botChangeConcerns(changed, { kinds: ['groups'] })
        // An items or workers change naming no bot can change every member's list; another bot's
        // changes nothing a member's list shows. A group change reaches the lists only by moving their
        // rooms, which re-reads them through the group list.
        const members = namedMembers(changed, ITEM_KINDS, itemMemberIds.current)
        const askers = namedMembers(changed, ASK_KINDS, itemMemberIds.current)
        if (rooms || members?.length !== 0 || askers?.length !== 0) {
          setItemReads((last) => ({
            rooms: last.rooms + (rooms ? 1 : 0),
            all: last.all + (members === null ? 1 : 0),
            bots: members?.length ? bumpEach(last.bots, members) : last.bots,
            asks:
              askers?.length !== 0
                ? {
                    all: last.asks.all + (askers === null ? 1 : 0),
                    bots: askers ? bumpEach(last.asks.bots, askers) : last.asks.bots
                  }
                : last.asks
          }))
        }
        // An items notice carries the host's new Needs you counts, which the bot list read would bring.
        const counts = changed?.needsYou?.counts
        if (counts) {
          setNeedsYou((last) => (sameCounts(last, counts) ? last : counts))
        }
        // A groups change naming other rooms leaves this one as it is.
        const room =
          botChangeConcerns(changed, { kinds: ['bot'] }) ||
          (botChangeConcerns(changed, { kinds: ['groups'] }) &&
            botGroupRoomConcerned(changed, groupId))
        if (!room) {
          return
        }
      }
      runRead(!relayed)
    }
    refreshRef.current = () => {
      if (relayed) {
        setItemReads((last) => ({
          rooms: last.rooms + 1,
          all: last.all + 1,
          bots: last.bots,
          asks: { all: last.asks.all + 1, bots: last.asks.bots }
        }))
      }
      runRead(true)
    }
    const stop = startHostBotRefresh({
      client,
      appState: AppState,
      refresh,
      listed: () => true,
      interest: () => ({ kinds: [...ROOM_KINDS, ...ITEM_KINDS, ...ASK_KINDS] }),
      eventsFromThisHost: !relayed
    })
    return () => {
      closed = true
      refreshRef.current = () => {}
      stop()
    }
  }, [apply, client, groupId, threadId, hostKey, relayed, visible, setError])
  const refresh = useCallback(() => refreshRef.current(), [])
  const loadEarlier = useCallback(async () => {
    if (!data?.hasEarlier) {
      return
    }
    earlierReads.current += 1
    try {
      const result = groupRead.interpret(
        await groupRead.request(client, {
          groupId,
          threadId,
          beforeSequence: data.messages[0]?.sequence,
          includeReplies: true
        })
      )
      apply({ kind: 'earlier', page: result, loadingEarlier: earlierReads.current > 1 })
    } catch (error) {
      setError(String(error))
    } finally {
      earlierReads.current -= 1
    }
  }, [apply, client, groupId, threadId, data, setError])
  const timeline = useMemo(
    () => botGroupRoomTimeline(data?.messages ?? [], data?.replies),
    [data?.messages, data?.replies]
  )
  const visibleTurns = useMemo(() => timeline.flatMap(botGroupRoomRowTurns), [timeline])
  // The members' sessions the room reads its turns from.
  const readers = useMemo(
    () =>
      data?.group.members.flatMap((member) => {
        const bot = bots.find((bot) => bot.id === member.botId)
        return bot && isBotAgent(bot.agent)
          ? [
              {
                sessionId: member.sessionId,
                agent: bot.agent,
                operationIds: visibleTurns
                  .filter((turn) => turn.sessionId === member.sessionId && !turn.revoked)
                  .map((turn) => turn.operationId)
              }
            ]
          : []
      }) ?? [],
    [data?.group.members, bots, visibleTurns]
  )
  return {
    data,
    group: room.data?.group,
    apply,
    bots,
    needsYou,
    itemReads,
    itemMemberIds,
    loadEarlier,
    timeline,
    refresh,
    readers
  }
}
