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
import { groupedBy } from '../../../src/shared/collections/grouped-by'
import { botGroupRoomTimeline } from '../../../src/shared/bots/groups/bot-group-room-order'
import type { BotGroupTurn } from '../../../src/shared/bots/groups/bot-group-schema'
import { isBotGroupPersonPost } from '../../../src/shared/bots/groups/bot-group-turn-takeovers'
import {
  earlierBotGroupPage,
  readBotGroupTranscript,
  reduceBotGroupTranscript,
  type BotGroupTranscript,
  type BotGroupTranscriptAction,
  type ReadRoom
} from '../../../src/shared/bots/groups/bot-group-transcript'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { hasWaitingBotAvatar } from './avatars/bot-avatar-uploads'
import { groupRead } from './bot-group-operations'
import { hostBotsKey, readHostBots } from './core/host-bots-read'
import type { BotGroupRoomPlace } from './bot-group-room-host'
import type { PhoneBot } from './core/host-bots-operations'
import { startHostBotRefresh } from './core/host-bot-refresh'
import {
  botChangeBotIds,
  botChangeConcerns,
  botGroupRoomConcerned,
  type BotChangeKind,
  type BotChangeScope
} from '../../../src/shared/bots/core/bot-change-scope'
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

// Deletion removes group membership before it finishes closing sessions and removing the bot.
// An ordinary departure leaves the bot on the host, so only recheck on a few existing polls.
const DEPARTURE_POLLS = 3

function trackDepartures(
  previous: BotGroupTranscript | null,
  page: BotGroupTranscript,
  listed: ReadonlySet<string> | undefined,
  departures: Map<string, number>
): boolean {
  const remaining = new Set(page.group.members.map((member) => member.botId))
  for (const id of remaining) {
    departures.delete(id)
  }
  // On first load only a sender on this page can leave a stale file link. The host also lists
  // unrelated bots, so its whole roster is not a substitute for the previous membership.
  const candidates = previous?.group.members ?? page.messages.flatMap((message) => message.turns)
  let found = false
  for (const { botId } of candidates) {
    if (!remaining.has(botId) && (!listed || listed.has(botId))) {
      departures.set(botId, DEPARTURE_POLLS)
      found = true
    }
  }
  // A past sender may have left long ago. Only observed departures warrant an immediate read.
  return previous !== null && found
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
/** A member session the room reads its turns from. */
export type MobileBotGroupReaderTurn = Pick<BotGroupTurn, 'sessionId' | 'agent'> & {
  operationIds: readonly string[]
  /** The room's person posts, whose steer into a turn a person's post opened takes its reply. */
  personOperationIds?: ReadonlySet<string>
}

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
  const data = room.threadId === threadId && room.data?.group.id === groupId ? room.data : null
  const roomData = useEffectEvent(() => data)
  const apply = useCallback(
    (action: BotGroupTranscriptAction) => dispatch({ threadId, action }),
    [threadId]
  )
  const [bots, setBots] = useState<PhoneBot[]>([])
  const [itemReads, setItemReads] = useState<BotGroupItemReads>({
    rooms: 0,
    all: 0,
    bots: {},
    asks: { all: 0, bots: {} }
  })
  // The members the Items drawer reads, which it sets from the group list: a thread room's own read
  // lists only the thread's members.
  const itemMemberIds = useRef<readonly string[]>([])
  const earlier = useRef<ReturnType<typeof earlierBotGroupPage>>(null)
  const refreshRef = useRef<() => void>(() => {})
  useEffect(() => {
    if (!visible) {
      return
    }
    let closed = false
    const readRoom: ReadRoom = async (query) =>
      groupRead.interpret(await groupRead.request(client, { groupId, threadId, ...query }))
    earlier.current = earlierBotGroupPage(
      readRoom,
      apply,
      (error) => setError(String(error)),
      () => !closed
    )
    let reading = false
    let pendingRoster = false
    let pendingRead = false
    let rosterLoaded = false
    let loadedBotIds: ReadonlySet<string> = new Set()
    const departures = new Map<string, number>()
    let lastPageJson = ''
    const runRead = (includeRoster: boolean): void => {
      if (reading) {
        pendingRead = true
        pendingRoster ||= includeRoster
        return
      }
      reading = true
      const needRoster = includeRoster || !rosterLoaded
      const checkDepartures = !needRoster && departures.size > 0
      const fetchRoster = needRoster || checkDepartures
      if (checkDepartures) {
        // Charge failed polls too. A mandatory roster read still retries until it succeeds.
        for (const [id, polls] of departures) {
          if (polls === 1) {
            departures.delete(id)
          } else {
            departures.set(id, polls - 1)
          }
        }
      } else if (needRoster) {
        // Until this read lands, so one that fails is tried again by the next refresh.
        rosterLoaded = false
      }
      const previous = roomData()
      void Promise.all([
        readBotGroupTranscript(readRoom, previous, undefined, () => !closed),
        fetchRoster ? readHostBots(client, hostKey) : Promise.resolve(null)
      ])
        .then(([page, botsRead]) => {
          if (closed) {
            return
          }
          const pageJson = relayed ? JSON.stringify(page) : ''
          const changed = !relayed || pageJson !== lastPageJson
          if (!relayed || needRoster || changed) {
            apply({ kind: 'recent', page })
          }
          lastPageJson = pageJson
          if (botsRead?.kind === 'bots') {
            rosterLoaded = true
            loadedBotIds = new Set(botsRead.bots.map((bot) => bot.id))
            for (const id of departures.keys()) {
              if (!loadedBotIds.has(id)) {
                departures.delete(id)
              }
            }
            setBots(botsRead.bots)
          }
          if (!relayed) {
            return
          }
          // A parallel roster read can finish before a deletion the transcript already reflects.
          const listed = needRoster ? loadedBotIds : undefined
          const departed = changed && trackDepartures(previous, page, listed, departures)
          if (
            departed ||
            (!needRoster && page.group.members.some((member) => !loadedBotIds.has(member.botId)))
          ) {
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
        // A groups change naming other rooms leaves this one as it is.
        const roster = botChangeConcerns(changed, { kinds: ['bot'] })
        if (roster || (rooms && botGroupRoomConcerned(changed, groupId))) {
          // A failed picture read is only retried by a bot list read.
          runRead(roster || hasWaitingBotAvatar(hostKey))
        }
        return
      }
      runRead(false)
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
      earlier.current = null
      refreshRef.current = () => {}
      stop()
    }
  }, [apply, client, groupId, threadId, hostKey, relayed, visible, setError])
  const refresh = useCallback(() => refreshRef.current(), [])
  const loadEarlier = useCallback(() => earlier.current?.(data), [data])
  const timeline = useMemo(
    () => botGroupRoomTimeline(data?.messages ?? [], data?.replies),
    [data?.messages, data?.replies]
  )
  // The members' sessions the room reads its turns from.
  const turns = useMemo(
    () =>
      groupedBy(
        timeline.flatMap((row) => row.turns).filter((turn) => !turn.revoked),
        (turn) => turn.sessionId
      ),
    [timeline]
  )
  // The room's person posts: one that joined a turn a person's post opened takes its reply.
  const personOperationIds = useMemo(
    () =>
      new Set(
        timeline.flatMap((row) =>
          isBotGroupPersonPost(row) ? row.turns.map((turn) => turn.operationId) : []
        )
      ),
    [timeline]
  )
  const readers = useMemo(
    () =>
      data?.group.members.flatMap((member) => {
        const bot = bots.find((bot) => bot.id === member.botId)
        return bot && isBotAgent(bot.agent)
          ? [
              {
                sessionId: member.sessionId,
                agent: bot.agent,
                operationIds: turns.get(member.sessionId)?.map((turn) => turn.operationId) ?? [],
                personOperationIds
              }
            ]
          : []
      }) ?? [],
    [data?.group.members, bots, turns, personOperationIds]
  )
  return {
    data,
    group: room.data?.group,
    apply,
    bots,
    itemReads,
    itemMemberIds,
    loadEarlier,
    timeline,
    refresh,
    readers
  }
}
