// A bot's thread and run sessions get no tab until someone opens one; while they have none, these stand
// in for their tab wherever native chat follows a tab, so they keep a status dot and still notify.
// A group member's session never gets one: it stands in where its room lives, the group's home.
import {
  readBotHostIds,
  readBots,
  readHostBots,
  readLiveBotHostIds,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { botHostTarget } from '@/lib/bot-hosts'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { watchBotGroups } from '@/lib/bot-group-list'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useAppStore } from '@/store'
import type { StructuredAgentSessionStatusChange } from '@/runtime/native-chat/status/structured-agent-session-status-dispatch'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { WindowOwnershipSnapshot } from '#shared/window-ownership/window-claims'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  getStructuredAgentSessionTabs,
  type StructuredTab
} from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import {
  botSessionStandIn,
  NO_BOT_BACKGROUND_SESSIONS,
  projectBotSessions
} from './bot-background-session-stand-in'

function hostFeed(hostId: ExecutionHostId) {
  return getStructuredAgentSessionStatusFeed(botHostTarget(hostId))
}

/** A shared agent's tabless chats alert through `useSharedBotTablessAttention`, so they stand in for nothing here. */
function hostsWithBots(hostIds: readonly ExecutionHostId[]): ExecutionHostId[] {
  return hostIds.filter((hostId) => readHostBots(hostId).length > 0 && !isSharedBotHost(hostId))
}

let current: readonly StructuredTab[] = NO_BOT_BACKGROUND_SESSIONS
let currentBySession = new Map<string, StructuredTab>()
const listeners = new Set<() => void>()
let stopWatching: (() => void) | null = null
type HostPlace = (summary: AgentSessionStatusSummary) => string | null
type StandIn = {
  bots: readonly Bot[]
  groups: readonly BotGroup[]
  unifiedTabsByWorktree: Record<string, Tab[]>
  ownershipSnapshot: WindowOwnershipSnapshot
  windowKey: string
  placeFor: (hostId: ExecutionHostId) => HostPlace
}
let standIn: StandIn | null = null

const tabKey = (hostId: ExecutionHostId | undefined, sessionId: string): string =>
  `${hostId ?? ''}\u0000${sessionId}`

/** The stand-in rule for the bots, groups, tabs and ownership as they are now, rebuilt only when one changes. */
function readStandIn(): StandIn {
  const bots = readBots()
  const groups = readBotGroups()
  const { unifiedTabsByWorktree } = useAppStore.getState()
  const ownershipSnapshot = getWindowOwnershipSnapshot()
  const windowKey = currentWindowKey()
  if (
    standIn?.bots !== bots ||
    standIn.groups !== groups ||
    standIn.unifiedTabsByWorktree !== unifiedTabsByWorktree ||
    standIn.ownershipSnapshot !== ownershipSnapshot ||
    standIn.windowKey !== windowKey
  ) {
    const places = new Map<ExecutionHostId, HostPlace>()
    standIn = {
      bots,
      groups,
      unifiedTabsByWorktree,
      ownershipSnapshot,
      windowKey,
      placeFor: (hostId) => {
        let place = places.get(hostId)
        if (!place) {
          place = botSessionStandIn(
            readHostBots(hostId),
            groups,
            unifiedTabsByWorktree,
            { snapshot: ownershipSnapshot, windowKey },
            hostId
          )
          places.set(hostId, place)
        }
        return place
      }
    }
  }
  return standIn
}

function recompute(): void {
  // Without bots there is nothing to stand in for, so no host's sessions are read.
  let next = NO_BOT_BACKGROUND_SESSIONS
  const hostIds = hostsWithBots(readBotHostIds())
  if (hostIds.length === 0) {
    standIn = null
  } else {
    const rule = readStandIn()
    const tabs: StructuredTab[] = []
    for (const hostId of hostIds) {
      tabs.push(
        ...projectBotSessions(hostFeed(hostId).getSnapshot(), rule.placeFor(hostId), hostId)
      )
    }
    next = tabs.length > 0 ? tabs : NO_BOT_BACKGROUND_SESSIONS
  }
  // Keep each session's object, so a status change elsewhere does not resubscribe its readers.
  const kept = next.map((tab) => {
    const prior = currentBySession.get(tabKey(tab.executionHostId, tab.entityId))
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
  currentBySession = new Map(current.map((tab) => [tabKey(tab.executionHostId, tab.entityId), tab]))
  listeners.forEach((listener) => listener())
}

// The feed keeps each session's place in its order, so an update that leaves every touched session
// standing in where it was (or not at all) leaves the projection as it was.
function onSessionsChange(
  hostId: ExecutionHostId,
  change: StructuredAgentSessionStatusChange
): void {
  const prior = standIn
  const rule = readStandIn()
  if (change !== null && rule === prior) {
    const sessions = hostFeed(hostId).getSnapshot()
    const place = rule.placeFor(hostId)
    const unmoved = (sessionId: string): boolean => {
      const summary = sessions.get(sessionId)
      const worktreeId = summary ? place(summary) : null
      const shown = currentBySession.get(tabKey(hostId, sessionId))
      return worktreeId === null
        ? shown === undefined
        : shown?.worktreeId === worktreeId &&
            shown.agentSessionAgent === summary?.agent &&
            shown.executionHostId === hostId
    }
    if (Array.from(change).every(unmoved)) {
      return
    }
  }
  recompute()
}

function watch(): () => void {
  // Only someone with bots listens to a host's sessions; everyone else pays nothing.
  const stopFeeds = new Map<ExecutionHostId, () => void>()
  let stopGroups: (() => void) | null = null
  const follow = (): void => {
    // An offline host keeps its last sessions standing in; its feed reopens once it can answer.
    const active = hostsWithBots(readLiveBotHostIds())
    for (const [hostId, stop] of stopFeeds) {
      if (!active.includes(hostId)) {
        stop()
        stopFeeds.delete(hostId)
      }
    }
    for (const hostId of active) {
      if (!stopFeeds.has(hostId)) {
        const feed = hostFeed(hostId)
        const unsubscribe = feed.subscribe((change) => onSessionsChange(hostId, change))
        const release = feed.activate()
        stopFeeds.set(hostId, () => {
          unsubscribe()
          release()
        })
      }
    }
    if (active.length > 0) {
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
    for (const stop of stopFeeds.values()) {
      stop()
    }
    stopFeeds.clear()
    stopGroups?.()
    stopGroups = null
  }
}

/** Watches only while something reads them. */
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
      standIn = null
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
