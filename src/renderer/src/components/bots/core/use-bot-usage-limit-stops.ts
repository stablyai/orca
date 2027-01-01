// A bot's chats, workers and runs stopped on their agent's usage limit, read from each relevant host's status feed.
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import { botHostTarget, botTarget, type BotOnHost } from '@/lib/bot-hosts'
import { readSharedNow, useNowSnapshot } from '@/lib/window-activity/use-now'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { Bot } from '#shared/bot-types'
import {
  botChatTreeWorkerCanBeUsageLimitStopped,
  botChatTreeWorkerStopHostId
} from '#shared/bots/chat-tree/bot-chat-live'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import {
  hostUsageLimitStops,
  type HostUsageLimitStop
} from '#shared/bots/hosts/host-usage-limit-stops'
import type { BotSidebarWorkspaceLike } from '#shared/bots/sidebar/bot-sidebar-chat-groups'
import { botWorkspaceHostKey } from '#shared/bots/workspaces/bot-workspace-chats'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

export type BotUsageLimitStop = HostUsageLimitStop

const STOP_TICK_MS = 60_000
const NO_STOPS: readonly BotUsageLimitStop[] = []

// Feed changes and minute ticks share one projection of the host's current stops.
function createStopReader(
  host: ReturnType<typeof hostUsageLimitStops>,
  workspaceIds: readonly string[]
) {
  const ids = new Set(workspaceIds)
  let previous: readonly BotUsageLimitStop[] | undefined
  let key = '[]'
  return (now = readSharedNow(STOP_TICK_MS)) => {
    const stops = host.stopsAt(now)
    if (stops !== previous) {
      key =
        stops.length && ids.size
          ? JSON.stringify(stops.filter((stop) => ids.has(stop.workspaceId)))
          : '[]'
      previous = stops
    }
    return key
  }
}

/** The stopped sessions in these workspaces (the bot's home and its workers'), soonest first. */
export function useBotUsageLimitStops(
  bot: BotOnHost,
  workspaceIds: readonly string[]
): readonly BotUsageLimitStop[] {
  const target = botTarget(bot)
  const feed = useMemo(() => getStructuredAgentSessionStatusFeed(target), [target])
  const hostStops = useMemo(() => hostUsageLimitStops(feed), [feed])
  useEffect(() => feed.activate(), [feed])
  const read = useMemo(() => createStopReader(hostStops, workspaceIds), [hostStops, workspaceIds])
  const key = useSyncExternalStore(hostStops.subscribe, read)
  // Only a bot with a stop needs the minute tick. A backwards jump can restore one.
  useNowSnapshot(STOP_TICK_MS, (now) => (read(now) === '[]' ? null : now))
  return useMemo(() => {
    const stops: BotUsageLimitStop[] = JSON.parse(key)
    return stops.length > 0 ? stops : NO_STOPS
  }, [key])
}

/** The Chats tab's stops: a chat by its session, a worker by `${hostId}\0${workspaceId}`. */
export type BotUsageLimitStopIndex = {
  /** Execution host the bot runs on (viewer coordinates). */
  hostId: ExecutionHostId
  bySession: ReadonlyMap<string, BotUsageLimitStop>
  byWorkspace: ReadonlyMap<string, BotUsageLimitStop>
}

const NO_INDEX: BotUsageLimitStopIndex = {
  hostId: LOCAL_EXECUTION_HOST_ID,
  bySession: new Map(),
  byWorkspace: new Map()
}

export function indexUsageLimitStops(
  stops: readonly BotUsageLimitStop[],
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): BotUsageLimitStopIndex {
  const canonicalHost = canonicalExecutionHostId(hostId) ?? hostId
  if (stops.length === 0) {
    return canonicalHost === LOCAL_EXECUTION_HOST_ID
      ? NO_INDEX
      : { hostId: canonicalHost, bySession: NO_INDEX.bySession, byWorkspace: NO_INDEX.byWorkspace }
  }
  // Soonest first, so a workspace with two stopped sessions shows the sooner one.
  const byWorkspace = new Map<string, BotUsageLimitStop>()
  for (const stop of stops) {
    const key = botWorkspaceHostKey(canonicalHost, stop.workspaceId)
    if (!byWorkspace.has(key)) {
      byWorkspace.set(key, stop)
    }
  }
  return {
    hostId: canonicalHost,
    bySession: new Map(stops.map((stop) => [stop.sessionId, stop])),
    byWorkspace
  }
}

export const BotUsageLimitStopsContext = createContext<BotUsageLimitStopIndex>(NO_INDEX)

export function useBotUsageLimitStopIndex(): BotUsageLimitStopIndex {
  return useContext(BotUsageLimitStopsContext)
}

type HostStopSubscription = {
  hostId: ExecutionHostId
  workspaceIds: readonly string[]
  feed: ReturnType<typeof getStructuredAgentSessionStatusFeed>
  hostStops: ReturnType<typeof hostUsageLimitStops>
}

type HostStopReaderEntry = {
  hostId: ExecutionHostId
  hostStops: ReturnType<typeof hostUsageLimitStops>
  ids: Set<string>
  previous: readonly BotUsageLimitStop[] | undefined
  filtered: readonly BotUsageLimitStop[]
}

function createMultiHostStopReader(subscriptions: readonly HostStopSubscription[]) {
  const entries: HostStopReaderEntry[] = subscriptions.map((sub) => ({
    hostId: sub.hostId,
    hostStops: sub.hostStops,
    ids: new Set(sub.workspaceIds),
    previous: undefined,
    filtered: NO_STOPS
  }))
  let key = '[]'
  return (now = readSharedNow(STOP_TICK_MS)) => {
    let changed = false
    for (const entry of entries) {
      const stops = entry.hostStops.stopsAt(now)
      if (stops !== entry.previous) {
        entry.previous = stops
        entry.filtered =
          stops.length && entry.ids.size
            ? stops.filter((stop) => entry.ids.has(stop.workspaceId))
            : NO_STOPS
        changed = true
      }
    }
    if (changed) {
      const nonEmpty = entries.flatMap((entry) =>
        entry.filtered.length > 0 ? [[entry.hostId, entry.filtered] as const] : []
      )
      key = nonEmpty.length > 0 ? JSON.stringify(nonEmpty) : '[]'
    }
    return key
  }
}

/** Usage-limit stop index covering the bot's host and any paired hosts where its active workers run. */
export function useBotChatUsageLimitStopIndex(
  bot: Pick<Bot, 'hostId' | 'folderWorkspaceId'>,
  chats: readonly Pick<BotChatTreeChat, 'running' | 'finished'>[],
  extraWorkspaces?: readonly Pick<BotSidebarWorkspaceLike, 'id' | 'hostId'>[]
): BotUsageLimitStopIndex {
  const botHostId = canonicalExecutionHostId(bot.hostId) ?? bot.hostId
  const hostWorkspaces = useMemo(() => {
    const byHost = new Map<ExecutionHostId, Set<string>>()
    const add = (hostId: ExecutionHostId, workspaceId: string): void => {
      if (!parseRoutableExecutionHostId(hostId)) {
        return
      }
      const canonical = canonicalExecutionHostId(hostId) ?? hostId
      let ids = byHost.get(canonical)
      if (!ids) {
        ids = new Set<string>()
        byHost.set(canonical, ids)
      }
      ids.add(workspaceId)
    }
    add(botHostId, folderWorkspaceKey(bot.folderWorkspaceId))
    for (const line of extraWorkspaces ?? []) {
      const lineHost =
        line.hostId === undefined ? LOCAL_EXECUTION_HOST_ID : canonicalExecutionHostId(line.hostId)
      if (lineHost) {
        add(lineHost, line.id)
      }
    }
    for (const chat of chats) {
      for (const worker of chat.running) {
        if (!worker.worktreeId || !botChatTreeWorkerCanBeUsageLimitStopped(worker)) {
          continue
        }
        const viewerHost = botChatTreeWorkerStopHostId(worker, botHostId)
        if (viewerHost) {
          add(viewerHost, worker.worktreeId)
        }
      }
    }
    return [...byHost.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([hostId, ids]) => ({ hostId, workspaceIds: [...ids].sort() }))
  }, [bot.folderWorkspaceId, botHostId, chats, extraWorkspaces])

  const hostWorkspacesKey = JSON.stringify(hostWorkspaces)
  const subscriptions = useMemo<readonly HostStopSubscription[]>(() => {
    const parsed: { hostId: ExecutionHostId; workspaceIds: string[] }[] =
      JSON.parse(hostWorkspacesKey)
    return parsed.map(({ hostId, workspaceIds }) => {
      const feed = getStructuredAgentSessionStatusFeed(botHostTarget(hostId))
      return { hostId, workspaceIds, feed, hostStops: hostUsageLimitStops(feed) }
    })
  }, [hostWorkspacesKey])

  useEffect(() => {
    const stops = subscriptions.map((sub) => sub.feed.activate())
    return () => {
      stops.forEach((stop) => stop())
    }
  }, [subscriptions])

  const subscribe = useMemo(
    () => (listener: () => void) => {
      const unsubs = subscriptions.map((sub) => sub.hostStops.subscribe(listener))
      return () => {
        unsubs.forEach((unsub) => unsub())
      }
    },
    [subscriptions]
  )
  const read = useMemo(() => createMultiHostStopReader(subscriptions), [subscriptions])
  const key = useSyncExternalStore(subscribe, read)
  useNowSnapshot(STOP_TICK_MS, (now) => (read(now) === '[]' ? null : now))

  return useMemo(() => {
    const entries: [ExecutionHostId, BotUsageLimitStop[]][] = JSON.parse(key)
    if (entries.length === 0) {
      return botHostId === LOCAL_EXECUTION_HOST_ID
        ? NO_INDEX
        : { hostId: botHostId, bySession: NO_INDEX.bySession, byWorkspace: NO_INDEX.byWorkspace }
    }
    const bySession = new Map<string, BotUsageLimitStop>()
    const byWorkspace = new Map<string, BotUsageLimitStop>()
    for (const [entryHostId, stops] of entries) {
      for (const stop of stops) {
        if (entryHostId === botHostId) {
          bySession.set(stop.sessionId, stop)
        }
        const workspaceKey = botWorkspaceHostKey(entryHostId, stop.workspaceId)
        if (!byWorkspace.has(workspaceKey)) {
          byWorkspace.set(workspaceKey, stop)
        }
      }
    }
    return { hostId: botHostId, bySession, byWorkspace }
  }, [key, botHostId])
}
