// A bot's thread and run sessions get no tab until someone opens one; while they have none, these stand
// in for their tab wherever native chat follows a tab, so they keep a status dot and still notify.
// A group member's session never gets one: it stands in where its room lives, the group's home.
import { readHostBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { listBotHosts } from '@/lib/bot-hosts'
import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import { watchBotGroups } from '@/lib/bot-group-list'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useAppStore } from '@/store'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  getStructuredAgentSessionTabs,
  type StructuredTab
} from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import {
  botSessionStandIn,
  NO_BOT_BACKGROUND_SESSIONS,
  projectBotSessions
} from './bot-background-session-stand-in'

function hostsWithBots() {
  return listBotHosts().filter((host) => readHostBots(host.hostId).length > 0)
}

let current: readonly StructuredTab[] = NO_BOT_BACKGROUND_SESSIONS
let currentBySession = new Map<string, StructuredTab>()
const listeners = new Set<() => void>()
let stopWatching: (() => void) | null = null

function recompute(): void {
  const { unifiedTabsByWorktree } = useAppStore.getState()
  const ownership = {
    snapshot: getWindowOwnershipSnapshot(),
    windowKey: currentWindowKey()
  }
  const next: StructuredTab[] = []
  for (const host of hostsWithBots()) {
    const place = botSessionStandIn(
      readHostBots(host.hostId),
      readBotGroupsOnHost(host.hostId) ?? [],
      unifiedTabsByWorktree,
      ownership,
      host.hostId
    )
    next.push(
      ...projectBotSessions(
        getStructuredAgentSessionStatusFeed(host.target).getSnapshot(),
        place,
        host.hostId
      )
    )
  }
  // Keep each session's object, so a status change elsewhere does not resubscribe its readers.
  const kept = next.map((tab) => {
    const prior = currentBySession.get(tab.entityId)
    return prior?.worktreeId === tab.worktreeId &&
      prior.agentSessionAgent === tab.agentSessionAgent &&
      prior.executionHostId === tab.executionHostId
      ? prior
      : tab
  })
  if (kept.length === current.length && kept.every((tab, index) => tab === current[index])) {
    return
  }
  current = kept.length > 0 ? kept : NO_BOT_BACKGROUND_SESSIONS
  currentBySession = new Map(current.map((tab) => [tab.entityId, tab]))
  listeners.forEach((listener) => listener())
}

function watch(): () => void {
  // Only a host that lists bots pays for that host's session feed.
  const stopFeeds = new Map<ExecutionHostId, () => void>()
  let stopGroups: (() => void) | null = null
  const follow = (): void => {
    const live = new Set(hostsWithBots().map((host) => host.hostId))
    for (const [hostId, stop] of stopFeeds) {
      if (!live.has(hostId)) {
        stop()
        stopFeeds.delete(hostId)
      }
    }
    for (const host of hostsWithBots()) {
      if (!stopFeeds.has(host.hostId)) {
        const feed = getStructuredAgentSessionStatusFeed(host.target)
        // subscribe() only listens; activate() opens the host stream the snapshot reads.
        const release = feed.activate()
        const unsubscribe = feed.subscribe(() => recompute())
        stopFeeds.set(host.hostId, () => {
          unsubscribe()
          release()
        })
      }
    }
    if (stopFeeds.size > 0) {
      stopGroups ??= watchBotGroups(recompute)
    } else {
      stopGroups?.()
      stopGroups = null
    }
    recompute()
  }
  const stops = [
    subscribeToBotChanges(follow),
    subscribeWindowOwnershipSnapshot(recompute),
    useAppStore.subscribe((state, previous) => {
      if (state.unifiedTabsByWorktree !== previous.unifiedTabsByWorktree) {
        recompute()
      }
    })
  ]
  follow()
  return () => {
    stops.forEach((stop) => stop())
    stopFeeds.forEach((stop) => stop())
    stopFeeds.clear()
    stopGroups?.()
  }
}

/** Watches only while something reads them; each listed bot host's status feed is held open here. */
export function subscribeBotBackgroundSessionTabs(listener: () => void): () => void {
  listeners.add(listener)
  stopWatching ??= watch()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopWatching?.()
      stopWatching = null
      current = NO_BOT_BACKGROUND_SESSIONS
      currentBySession = new Map()
    }
  }
}

export function readBotBackgroundSessionTabs(): readonly StructuredTab[] {
  return current
}

/** Every structured tab, a bot's tabless sessions first so a session that just got its tab projects for it. */
export function withBotSessions(
  unifiedTabsByWorktree: Record<string, Tab[]>
): readonly StructuredTab[] {
  return joinBotSessions(current, getStructuredAgentSessionTabs(unifiedTabsByWorktree))
}

let lastJoin: {
  background: readonly StructuredTab[]
  tabs: readonly StructuredTab[]
  joined: readonly StructuredTab[]
} | null = null

/** The same list for the same inputs, so the status bridge's identity skip holds while a bot has
 *  tabless sessions. */
function joinBotSessions(
  background: readonly StructuredTab[],
  tabs: readonly StructuredTab[]
): readonly StructuredTab[] {
  if (background.length === 0) {
    return tabs
  }
  if (lastJoin?.background !== background || lastJoin.tabs !== tabs) {
    lastJoin = { background, tabs, joined: [...background, ...tabs] }
  }
  return lastJoin.joined
}
