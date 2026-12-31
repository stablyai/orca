import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { isBotAgent } from '#shared/bot-types'
import { AppState } from 'react-native'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { groupedBy } from '#shared/collections/grouped-by'
import { botGroupRoomTimeline } from '#shared/bots/groups/bot-group-room-order'
import { withCurrentBotGroupLooks } from '#shared/bots/groups/bot-group-roster'
import type { BotGroupTurn } from '#shared/bots/groups/bot-group-schema'
import { isBotGroupPersonPost } from '#shared/bots/groups/bot-group-turn-takeovers'
import { readBotGroupTranscript, type ReadRoom } from '#shared/bots/groups/bot-group-transcript'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { hasWaitingBotAvatar } from './avatars/bot-avatar-uploads'
import { groupRead } from './bot-group-operations'
import { useBotGroupRoomRead } from './bot-group-room-read'
import { useEarlierBotGroupPosts } from './use-earlier-bot-group-posts'
import { botErrorText } from './core/bot-failure-message'
import { hostBotsKey, readHostBots } from './core/host-bots-read'
import { relayedGroupRoster } from './relayed-group-roster'
import type { BotGroupRoomPlace } from './bot-group-room-host'
import type { PhoneBot } from './core/host-bots-operations'
import { startHostBotRefresh } from './core/host-bot-refresh'
import {
  botChangeBotIds,
  botChangeConcerns,
  botGroupRoomConcerned,
  type BotChangeKind,
  type BotChangeScope
} from '#shared/bots/core/bot-change-scope'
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

const NO_BOTS: PhoneBot[] = []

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
  setTranscriptReadError: (message: string | null) => void
) {
  const { groupId } = place
  const hostKey = hostBotsKey(place.pairedHostId, place.executionHost)
  const relayed =
    place.executionHost !== undefined && place.executionHost !== LOCAL_EXECUTION_HOST_ID
  const { data, apply } = useBotGroupRoomRead(place, threadId)
  const roomData = useEffectEvent(() => data)
  // Name and threads while another room loads.
  const [lastGroup, setLastGroup] = useState<BotGroup>()
  useEffect(() => {
    if (data) {
      setLastGroup(data.group)
    }
  }, [data])
  const [failure, setFailure] = useState<{ threadId: string | undefined; error: unknown } | null>(
    null
  )
  // The room this look has read; a kept copy or a failed read is not one.
  const [loaded, setLoaded] = useState<{ threadId: string | undefined } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const { earlierPhase, loadEarlier, startEarlier } = useEarlierBotGroupPosts(data)
  // Undefined until the computer has answered: no bots is an answer too.
  const [listedBots, setBots] = useState<PhoneBot[]>()
  const bots = listedBots ?? NO_BOTS
  const [itemReads, setItemReads] = useState<BotGroupItemReads>({
    rooms: 0,
    all: 0,
    bots: {},
    asks: { all: 0, bots: {} }
  })
  // The members the Items drawer reads, which it sets from the group list: a thread room's own read
  // lists only the thread's members.
  const itemMemberIds = useRef<readonly string[]>([])
  const [pageReads] = useState(() => new Set<() => void>())
  /** Calls back after each read of the room, one that found its page unchanged too. */
  const onPageRead = useCallback(
    (listener: () => void) => {
      pageReads.add(listener)
      return () => void pageReads.delete(listener)
    },
    [pageReads]
  )
  const refreshRef = useRef<() => void>(() => {})
  useEffect(() => {
    if (!visible) {
      return
    }
    let closed = false
    const readRoom: ReadRoom = async (query) =>
      groupRead.interpret(await groupRead.request(client, { groupId, threadId, ...query }))
    const relay = relayed ? relayedGroupRoster(client, hostKey, roomData(), setBots) : undefined
    const stopEarlier = startEarlier(readRoom, (action) => {
      if (action.kind === 'earlier') {
        relay?.earlier(roomData(), action.page)
      }
      apply(action)
    })
    let reading = false
    let pendingRoster = false
    let pendingRead = false
    let rosterLoaded = false
    let lastPageJson = ''
    const runRead = (includeRoster: boolean): void => {
      if (reading) {
        pendingRead = true
        pendingRoster ||= includeRoster
        return
      }
      reading = true
      const fetchRoster = includeRoster || !rosterLoaded
      if (fetchRoster) {
        relay?.cancel()
        // A failed required read still retries on the next refresh.
        rosterLoaded = false
      } else {
        relay?.check()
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
          setTranscriptReadError(null)
          const pageJson = relayed ? JSON.stringify(page) : ''
          const changed = !relayed || pageJson !== lastPageJson
          if (!relayed || fetchRoster || changed) {
            apply({ kind: 'recent', page })
          }
          setFailure(null)
          setLoaded({ threadId })
          lastPageJson = pageJson
          pageReads.forEach((listener) => listener())
          if (botsRead?.kind === 'bots') {
            rosterLoaded = true
            setBots(botsRead.bots)
          }
          if (relay?.needsRefresh(page, changed, previous, botsRead, roomData())) {
            pendingRead = true
            pendingRoster = true
          }
        })
        .catch((error: unknown) => {
          if (!closed && roomData()) {
            setTranscriptReadError(botErrorText(error))
          } else if (!closed) {
            setFailure({ threadId, error })
          }
        })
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
      setLoaded(null)
      relay?.cancel()
      stopEarlier()
      refreshRef.current = () => {}
      stop()
    }
  }, [
    apply,
    client,
    groupId,
    threadId,
    hostKey,
    relayed,
    visible,
    setTranscriptReadError,
    startEarlier,
    attempt,
    pageReads
  ])
  const refresh = useCallback(() => refreshRef.current(), [])
  // Starts over, so a read that never answers is not waited for.
  const retry = useCallback(() => {
    setFailure(null)
    setAttempt((count) => count + 1)
  }, [])
  const saved = useMemo(
    () => botGroupRoomTimeline(data?.messages ?? [], data?.replies, data?.hasEarlier),
    [data?.messages, data?.replies, data?.hasEarlier]
  )
  const timeline = useMemo(
    () => withCurrentBotGroupLooks(saved, data?.group.hostId, bots),
    [saved, data?.group.hostId, bots]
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
    loaded: loaded !== null && loaded.threadId === threadId,
    /** Why this room has nothing to show; null while it is read. */
    failure: !data && failure?.threadId === threadId ? failure : null,
    group: data?.group ?? lastGroup,
    apply,
    bots,
    botsRead: listedBots !== undefined,
    itemReads,
    itemMemberIds,
    loadEarlier,
    earlierPhase,
    timeline,
    refresh,
    onPageRead,
    retry,
    readers
  }
}
