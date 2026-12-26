// A bot's chats, workers and runs stopped on their agent's usage limit, read from its host's status feed.
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import { botTarget, type BotOnHost } from '@/lib/bot-hosts'
import { readSharedNow, useNowSnapshot } from '@/lib/window-activity/use-now'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../../shared/bots/chat-tree/bot-chat-tree'
import {
  hostUsageLimitStops,
  type HostUsageLimitStop
} from '../../../../../shared/bots/hosts/host-usage-limit-stops'
import type { BotSidebarWorkspaceLike } from '../../../../../shared/bots/sidebar/bot-sidebar-chat-groups'
import { botWorkspaceHostKey } from '../../../../../shared/bots/workspaces/bot-workspace-chats'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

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
  /** Execution host these workspace stops were read from (viewer coordinates). */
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
  if (stops.length === 0) {
    return hostId === LOCAL_EXECUTION_HOST_ID
      ? NO_INDEX
      : { hostId, bySession: NO_INDEX.bySession, byWorkspace: NO_INDEX.byWorkspace }
  }
  // Soonest first, so a workspace with two stopped sessions shows the sooner one.
  const byWorkspace = new Map<string, BotUsageLimitStop>()
  for (const stop of stops) {
    const key = botWorkspaceHostKey(hostId, stop.workspaceId)
    if (!byWorkspace.has(key)) {
      byWorkspace.set(key, stop)
    }
  }
  return { hostId, bySession: new Map(stops.map((stop) => [stop.sessionId, stop])), byWorkspace }
}

export const BotUsageLimitStopsContext = createContext<BotUsageLimitStopIndex>(NO_INDEX)

export function useBotUsageLimitStopIndex(): BotUsageLimitStopIndex {
  return useContext(BotUsageLimitStopsContext)
}

/** Usage-limit stop index covering the bot's home and workspaces on the bot's host. */
export function useBotChatUsageLimitStopIndex(
  bot: Pick<Bot, 'hostId' | 'folderWorkspaceId'>,
  chats: readonly Pick<BotChatTreeChat, 'running' | 'finished'>[],
  extraWorkspaces?: readonly Pick<BotSidebarWorkspaceLike, 'id' | 'hostId'>[]
): BotUsageLimitStopIndex {
  const stopWorkspaces = useMemo(() => {
    const ids = new Set<string>([folderWorkspaceKey(bot.folderWorkspaceId)])
    for (const line of extraWorkspaces ?? []) {
      if ((line.hostId ?? LOCAL_EXECUTION_HOST_ID) === bot.hostId) {
        ids.add(line.id)
      }
    }
    for (const chat of chats) {
      for (const worker of [...chat.running, ...chat.finished]) {
        if (
          worker.worktreeId &&
          !(worker.host === 'remote' && !worker.hostId) &&
          (!worker.hostId ||
            worker.hostId === LOCAL_EXECUTION_HOST_ID ||
            worker.hostId === bot.hostId)
        ) {
          ids.add(worker.worktreeId)
        }
      }
    }
    return [...ids]
  }, [bot.folderWorkspaceId, bot.hostId, chats, extraWorkspaces])
  const stops = useBotUsageLimitStops(bot, stopWorkspaces)
  return useMemo(() => indexUsageLimitStops(stops, bot.hostId), [stops, bot.hostId])
}
