// A bot's chats, workers and runs stopped on their agent's usage limit, read from its host's status feed.
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import { botTarget, type BotOnHost } from '@/lib/bot-hosts'
import { readSharedNow, useNowSnapshot } from '@/lib/window-activity/use-now'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import {
  hostUsageLimitStops,
  type HostUsageLimitStop
} from '../../../../../shared/bots/hosts/host-usage-limit-stops'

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

/** The stopped sessions in these workspaces (the bot's home and its workers'), soonest first. Reads its
 *  host only while `enabled`. */
export function useBotUsageLimitStops(
  bot: BotOnHost,
  workspaceIds: readonly string[],
  enabled = true
): readonly BotUsageLimitStop[] {
  const target = botTarget(bot)
  const feed = useMemo(() => getStructuredAgentSessionStatusFeed(target), [target])
  const hostStops = useMemo(() => hostUsageLimitStops(feed), [feed])
  useEffect(() => (enabled ? feed.activate() : undefined), [enabled, feed])
  const read = useMemo(() => createStopReader(hostStops, workspaceIds), [hostStops, workspaceIds])
  const key = useSyncExternalStore(hostStops.subscribe, read)
  // Only a bot with a stop needs the minute tick. A backwards jump can restore one.
  useNowSnapshot(STOP_TICK_MS, (now) => (read(now) === '[]' ? null : now))
  return useMemo(() => {
    const stops: BotUsageLimitStop[] = JSON.parse(key)
    return stops.length > 0 ? stops : NO_STOPS
  }, [key])
}

/** The Chats tab's stops: a chat by its session, a worker by its workspace. */
export type BotUsageLimitStopIndex = {
  bySession: ReadonlyMap<string, BotUsageLimitStop>
  byWorkspace: ReadonlyMap<string, BotUsageLimitStop>
}

const NO_INDEX: BotUsageLimitStopIndex = { bySession: new Map(), byWorkspace: new Map() }

export function indexUsageLimitStops(stops: readonly BotUsageLimitStop[]): BotUsageLimitStopIndex {
  if (stops.length === 0) {
    return NO_INDEX
  }
  // Soonest first, so a workspace with two stopped sessions shows the sooner one.
  const byWorkspace = new Map<string, BotUsageLimitStop>()
  for (const stop of stops) {
    if (!byWorkspace.has(stop.workspaceId)) {
      byWorkspace.set(stop.workspaceId, stop)
    }
  }
  return { bySession: new Map(stops.map((stop) => [stop.sessionId, stop])), byWorkspace }
}

export const BotUsageLimitStopsContext = createContext<BotUsageLimitStopIndex>(NO_INDEX)

export function useBotUsageLimitStopIndex(): BotUsageLimitStopIndex {
  return useContext(BotUsageLimitStopsContext)
}
