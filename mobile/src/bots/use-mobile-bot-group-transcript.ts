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
  acceptsEarlierBotGroupPage,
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
import { hostBotsKey, readHostBots, type HostBotsRead } from './core/host-bots-read'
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

function recheckAfterMembershipChange(
  previous: BotGroupTranscript['group'] | null,
  page: BotGroupTranscript,
  departures: Map<string, number>,
  read: HostBotsRead | null,
  listed: ReadonlyMap<string, PhoneBot> | undefined,
  tracked: Set<string>
): boolean {
  const members = new Set(page.group.members.map((member) => member.botId))
  let departed = false
  const track = ({ botId }: { botId: string }) => {
    const sender = listed?.has(botId)
    if (!previous && (sender === false || tracked.has(botId))) {
      return
    }
    if (!members.has(botId) && (read?.kind !== 'bots' || read.incomplete || sender)) {
      // Check a newly observed departure immediately. A historical sender can wait for the next poll.
      const immediate = previous && read?.kind === 'bots'
      tracked.add(botId)
      departures.set(botId, immediate ? DEPARTURE_POLLS + 1 : DEPARTURE_POLLS)
      departed = true
    }
  }
  if (previous) {
    for (const id of members) {
      departures.delete(id)
      tracked.delete(id)
    }
    previous.members.forEach(track)
  } else {
    // Only senders in earlier posts can be identified as former members on first load.
    for (const post of page.messages) {
      post.turns.forEach(track)
    }
    page.replies?.forEach(({ turn }) => track(turn))
  }
  return departed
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
      (action) => {
        const current = roomData()
        if (relayed && current && action.kind === 'earlier') {
          const latest =
            observed && observed.revision >= current.group.revision
              ? { ...current, group: observed }
              : current
          if (acceptsEarlierBotGroupPage(latest, action.page)) {
            // The first roster may still be loading when React receives this page.
            recheckAfterMembershipChange(
              null,
              action.page,
              departures,
              null,
              historyChecked ? listed : undefined,
              tracked
            )
          }
        }
        apply(action)
      },
      (error) => setError(String(error)),
      () => !closed
    )
    let reading = false
    let pendingRoster = false
    let pendingRead = false
    let rosterLoaded = false
    let historyChecked = false
    let listed = new Map<string, PhoneBot>()
    let restored: Set<string> | undefined
    const tracked = new Set<string>()
    let observed = roomData()?.group
    const departures = new Map<string, number>()
    let checking: AbortController | undefined
    let lastPageJson = ''
    const applyRoster = (read: Extract<HostBotsRead, { kind: 'bots' }>) => {
      rosterLoaded = true
      listed = new Map(read.bots.map((bot) => [bot.id, bot]))
      restored = undefined
      if (!read.incomplete) {
        for (const id of tracked) {
          if (!listed.has(id)) {
            tracked.delete(id)
            departures.delete(id)
          }
        }
      }
      setBots(read.bots)
    }
    const checkRoster = () => {
      if (checking || !rosterLoaded) {
        return
      }
      // Count attempts, even on failure. A slow check must not block transcript polls.
      const checkingIds = new Set(departures.keys())
      for (const [id, left] of departures) {
        if (left === 1) {
          departures.delete(id)
        } else {
          departures.set(id, left - 1)
        }
      }
      const check = new AbortController()
      checking = check
      void readHostBots(client, hostKey, { signal: check.signal }, undefined, {
        bindPeer: false,
        roomCheck: checkingIds
      }).then((read) => {
        if (check.signal.aborted) {
          return
        }
        checking = undefined
        if (read.kind !== 'bots' || !read.missingSenders) {
          return
        }
        // A private check must not introduce an unrelated bot before its normal join refresh.
        let changed = false
        for (const bot of read.bots) {
          const current = listed.get(bot.id)
          if (
            current?.folderWorkspaceId !== bot.folderWorkspaceId ||
            current?.shareViewer?.accountId !== bot.shareViewer?.accountId
          ) {
            if (!current) {
              // A bot restored by a private read still needs a full listing if it rejoins.
              restored ??= new Set()
              restored.add(bot.id)
            }
            listed.set(bot.id, bot)
            changed = true
          }
        }
        for (const id of read.missingSenders) {
          departures.delete(id)
          tracked.delete(id)
          changed = listed.delete(id) || changed
        }
        if (changed) {
          setBots([...listed.values()])
        }
      })
    }
    const runRead = (includeRoster: boolean): void => {
      if (reading) {
        pendingRead = true
        pendingRoster ||= includeRoster
        return
      }
      reading = true
      const fetchRoster = includeRoster || !rosterLoaded
      if (fetchRoster) {
        checking?.abort()
        checking = undefined
        // A failed required read still retries on the next refresh.
        rosterLoaded = false
      } else if (departures.size > 0) {
        checkRoster()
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
          if (!relayed || fetchRoster || changed) {
            apply({ kind: 'recent', page })
          }
          lastPageJson = pageJson
          if (botsRead?.kind === 'bots') {
            applyRoster(botsRead)
          }
          if (!relayed) {
            return
          }
          if (!historyChecked && botsRead?.kind === 'bots' && botsRead.enabled) {
            historyChecked = true
            // Older pages can arrive before a failed first roster read recovers.
            const retained = roomData()
            if (retained) {
              recheckAfterMembershipChange(null, retained, departures, botsRead, listed, tracked)
            }
            recheckAfterMembershipChange(null, page, departures, botsRead, listed, tracked)
          }
          // A queued poll can start before React commits the previous page.
          if (previous && (!observed || previous.group.revision > observed.revision)) {
            observed = previous.group
          }
          let recheck = false
          if (changed && (!observed || page.group.revision >= observed.revision)) {
            if (observed) {
              recheck = recheckAfterMembershipChange(
                observed,
                page,
                departures,
                botsRead,
                listed,
                tracked
              )
            }
            observed = page.group
          }
          if (
            !fetchRoster &&
            (recheck ||
              page.group.members.some(
                (member) => !listed.has(member.botId) || restored?.has(member.botId)
              ))
          ) {
            pendingRead = true
            pendingRoster = true
          } else if (recheck) {
            checkRoster()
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
      checking?.abort()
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
