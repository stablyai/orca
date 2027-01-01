// React hooks reading live session-status feed entries for bots whose homes live in another window.
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { botHostTarget, type BotRef } from '@/lib/bot-hosts'
import { shallow } from '@/store/shallow'
import {
  isWorkspaceOwnedByThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  getStructuredAgentSessionStatusFeed,
  type StructuredAgentSessionStatusFeedOwner
} from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type {
  AgentStatusEntry,
  AgentStatusState
} from '#shared/agent-status/contracts/agent-status-types'
import { botGroupRoomMembers, type BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupStatus } from '#shared/bots/groups/bot-group-status'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { WindowOwnershipSnapshot } from '#shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  agentStatusEntryFromSessionSummary,
  botGroupFeedStatus,
  botHomeFeedAgentStatusEntries,
  EMPTY_FEED_AGENT_STATUS_ENTRIES,
  homeFeedActivity,
  rankBotFeedHomeStatus,
  sameFeedAgentStatusEntries,
  sameHomeFeedActivity,
  type HomeFeedActivity
} from './bot-feed-home-status-projection'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

export { agentStatusEntryFromSessionSummary, rankBotFeedHomeStatus }

const EMPTY_HOME_FEED_MAP: ReadonlyMap<string, never> = new Map<string, never>()
/** Subscribes to the bot host's status feed for `homeWorkspaceId` only while `enabled` is true. */
export function useBotHomeFeedAgentStatusEntries(
  bot: BotRef,
  homeWorkspaceId: string,
  enabled: boolean
): readonly AgentStatusEntry[] {
  const hostId = bot.hostId
  const feed = useMemo(
    () => (enabled ? getStructuredAgentSessionStatusFeed(botHostTarget(hostId)) : null),
    [enabled, hostId]
  )
  useEffect(() => (feed ? feed.activate() : undefined), [feed])
  const cacheRef = useRef<{
    feed: typeof feed
    homeWorkspaceId: string
    entries: readonly AgentStatusEntry[]
    sessionIds: Set<string>
  }>({
    feed: null,
    homeWorkspaceId: '',
    entries: EMPTY_FEED_AGENT_STATUS_ENTRIES,
    sessionIds: new Set()
  })

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!feed) {
        return subscribeToNothing()
      }
      return feed.subscribe((change) => {
        if (change !== null) {
          const snapshot = feed.getSnapshot()
          const tracked = cacheRef.current.sessionIds
          let relevant = false
          for (const sessionId of change) {
            if (
              tracked.has(sessionId) ||
              snapshot.get(sessionId)?.workspaceId === homeWorkspaceId
            ) {
              relevant = true
              break
            }
          }
          if (!relevant) {
            return
          }
        }
        listener()
      })
    },
    [feed, homeWorkspaceId]
  )

  const getSnapshot = useCallback((): readonly AgentStatusEntry[] => {
    if (!feed) {
      return EMPTY_FEED_AGENT_STATUS_ENTRIES
    }
    const next = botHomeFeedAgentStatusEntries(feed.getSnapshot(), homeWorkspaceId)
    const prev = cacheRef.current
    if (
      prev.feed === feed &&
      prev.homeWorkspaceId === homeWorkspaceId &&
      sameFeedAgentStatusEntries(prev.entries, next)
    ) {
      return prev.entries
    }
    const sessionIds = new Set<string>()
    for (const summary of feed.getSnapshot().values()) {
      if (summary.workspaceId === homeWorkspaceId) {
        sessionIds.add(summary.sessionId)
      }
    }
    cacheRef.current = { feed, homeWorkspaceId, entries: next, sessionIds }
    return next
  }, [feed, homeWorkspaceId])

  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_FEED_AGENT_STATUS_ENTRIES)
}

/** The feed to read a group's rooms from while another window holds them, whose rows this store lacks. */
export function movedRoomFeed(group: BotGroup, ownership?: WindowOwnershipSnapshot) {
  const home = folderWorkspaceKey(group.folderWorkspaceId)
  return isWorkspaceOwnedByThisWindow(home, group.hostId, ownership)
    ? null
    : getStructuredAgentSessionStatusFeed(botHostTarget(group.hostId))
}

export function subscribeRoomFeed(
  feed: StructuredAgentSessionStatusFeedOwner,
  members: BotGroup['members'],
  listener: () => void
): () => void {
  const stops = [
    feed.activate(),
    ...members.map(({ sessionId }) => feed.subscribeSession(sessionId, listener))
  ]
  return () => stops.forEach((stop) => stop())
}

/** The dot of one of a group's rooms: from the feed while it is moved, else from the store. */
export const readBotRoomStatus = (
  feed: StructuredAgentSessionStatusFeedOwner | null,
  members: BotGroup['members'],
  statusByPaneKey: Parameters<typeof botGroupStatus>[1]
): ReturnType<typeof botGroupStatus> =>
  feed
    ? botGroupFeedStatus({ members }, feed.getSnapshot())
    : botGroupStatus({ members }, statusByPaneKey, Date.now())

/** A moved group's dot from its host's feed; null while its rooms are this window's. */
export function useMovedGroupStatus(
  group: BotGroup,
  moved: boolean
): ReturnType<typeof botGroupStatus> {
  const feed = useMemo(
    () => (moved ? getStructuredAgentSessionStatusFeed(botHostTarget(group.hostId)) : null),
    [moved, group.hostId]
  )
  const subscribe = useCallback(
    (listener: () => void) =>
      feed
        ? subscribeRoomFeed(feed, botGroupRoomMembers(group).flat(), listener)
        : subscribeToNothing(),
    [feed, group]
  )
  const read = useCallback(
    () => (feed ? botGroupFeedStatus(group, feed.getSnapshot()) : null),
    [feed, group]
  )
  return useSyncExternalStore(subscribe, read, () => null)
}

/** Returns the same array while no dot changes, as `useSyncExternalStore` needs. */
function createMovedGroupStatusesReader(
  moved: readonly { group: BotGroup; feed: StructuredAgentSessionStatusFeedOwner }[]
): () => readonly ReturnType<typeof botGroupStatus>[] {
  let last: ReturnType<typeof botGroupStatus>[] = []
  return () => {
    const next = moved.map(({ group, feed }) => botGroupFeedStatus(group, feed.getSnapshot()))
    if (!shallow(last, next)) {
      last = next
    }
    return last
  }
}

/** The dots of the groups among `groups` that another window holds, by entry id. */
export function useMovedGroupStatuses(
  groups: readonly { id: string; group: BotGroup }[]
): ReadonlyMap<string, ReturnType<typeof botGroupStatus>> {
  const ownership = useWindowOwnershipSnapshot()
  const moved = useMemo(
    () =>
      groups.flatMap(({ id, group }) => {
        const feed = movedRoomFeed(group, ownership)
        return feed ? [{ id, group, feed }] : []
      }),
    [groups, ownership]
  )
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = moved.map(({ group, feed }) =>
        subscribeRoomFeed(feed, botGroupRoomMembers(group).flat(), listener)
      )
      return () => stops.forEach((stop) => stop())
    },
    [moved]
  )
  const read = useMemo(() => createMovedGroupStatusesReader(moved), [moved])
  const statuses = useSyncExternalStore(subscribe, read, read)
  return useMemo(
    () => new Map(moved.map(({ id }, index) => [id, statuses[index] ?? null])),
    [moved, statuses]
  )
}

/** Reads a single session's live `AgentStatusState` from its host's status feed only while `enabled` is true. */
export function useBotSessionFeedState(
  bot: BotRef | null,
  sessionId: string | null,
  enabled: boolean
): AgentStatusState | null {
  const hostId = bot?.hostId ?? null
  const feed = useMemo(
    () =>
      enabled && hostId && sessionId
        ? getStructuredAgentSessionStatusFeed(botHostTarget(hostId))
        : null,
    [enabled, hostId, sessionId]
  )
  useEffect(() => (feed ? feed.activate() : undefined), [feed])
  const subscribe = useCallback(
    (listener: () => void) =>
      feed && sessionId ? feed.subscribeSession(sessionId, listener) : subscribeToNothing(),
    [feed, sessionId]
  )
  const getSnapshot = useCallback((): AgentStatusState | null => {
    if (!feed || !sessionId) {
      return null
    }
    const summary = feed.getSnapshot().get(sessionId)
    return summary ? agentStatusEntryFromSessionSummary(summary).state : null
  }, [feed, sessionId])
  return useSyncExternalStore(subscribe, getSnapshot, () => null)
}

export const botHomeFeedKey = (hostId: BotRef['hostId'], homeKey: string): string =>
  JSON.stringify([hostId, homeKey])

type FeedHomes = readonly { home: FolderWorkspace; bot: BotRef | null }[]

/** Live home activity flags for every bot in `homes` whose home is owned by another window. */
export const useUnownedBotHomeFeedActivityFlags = (
  homes: FeedHomes,
  ownershipSnapshot: WindowOwnershipSnapshot
): ReadonlyMap<string, HomeFeedActivity> =>
  useUnownedBotHomeFeed(homes, ownershipSnapshot, homeFeedActivity, sameHomeFeedActivity)

/** What `project` reads from the feed rows of every home in `homes` that another window owns; a
 *  home's value changes only when `same` says so. */
export function useUnownedBotHomeFeed<T>(
  homes: FeedHomes,
  ownershipSnapshot: WindowOwnershipSnapshot,
  project: (entries: readonly AgentStatusEntry[]) => T,
  same: (left: T | undefined, right: T) => boolean
): ReadonlyMap<string, T> {
  const feedsByHost = useMemo(() => {
    const map = new Map<
      BotRef['hostId'],
      { feed: ReturnType<typeof getStructuredAgentSessionStatusFeed>; homeKeys: Set<string> }
    >()
    for (const { home, bot } of homes) {
      if (!bot) {
        continue
      }
      const homeKey = folderWorkspaceKey(home.id)
      if (isWorkspaceOwnedByThisWindow(homeKey, bot.hostId, ownershipSnapshot)) {
        continue
      }
      let bucket = map.get(bot.hostId)
      if (!bucket) {
        bucket = {
          feed: getStructuredAgentSessionStatusFeed(botHostTarget(bot.hostId)),
          homeKeys: new Set()
        }
        map.set(bot.hostId, bucket)
      }
      bucket.homeKeys.add(homeKey)
    }
    return map
  }, [homes, ownershipSnapshot])

  useEffect(() => {
    if (feedsByHost.size === 0) {
      return undefined
    }
    const releases = [...feedsByHost.values()].map(({ feed }) => feed.activate())
    return () => {
      releases.forEach((release) => release())
    }
  }, [feedsByHost])

  const cacheRef = useRef<{
    feedsByHost: typeof feedsByHost
    values: ReadonlyMap<string, T>
    sessionIds: Set<string>
  }>({ feedsByHost: new Map(), values: EMPTY_HOME_FEED_MAP, sessionIds: new Set() })

  const subscribe = useCallback(
    (listener: () => void) => {
      if (feedsByHost.size === 0) {
        return subscribeToNothing()
      }
      const unsubs = [...feedsByHost.values()].map(({ feed, homeKeys }) =>
        feed.subscribe((change) => {
          if (change !== null) {
            const snapshot = feed.getSnapshot()
            const tracked = cacheRef.current.sessionIds
            let relevant = false
            for (const sessionId of change) {
              const ws = snapshot.get(sessionId)?.workspaceId
              if (tracked.has(sessionId) || (ws !== undefined && homeKeys.has(ws))) {
                relevant = true
                break
              }
            }
            if (!relevant) {
              return
            }
          }
          listener()
        })
      )
      return () => {
        unsubs.forEach((unsub) => unsub())
      }
    },
    [feedsByHost]
  )

  const getSnapshot = useCallback((): ReadonlyMap<string, T> => {
    if (feedsByHost.size === 0) {
      return EMPTY_HOME_FEED_MAP
    }
    const next = new Map<string, T>()
    const sessionIds = new Set<string>()
    for (const [hostId, bucket] of feedsByHost) {
      const { feed, homeKeys } = bucket
      const byHome = new Map(
        [...homeKeys].map((key) => [key, new Map<string, AgentSessionStatusSummary>()])
      )
      for (const [sessionId, summary] of feed.getSnapshot()) {
        const home = byHome.get(summary.workspaceId)
        if (home) {
          home.set(sessionId, summary)
          sessionIds.add(sessionId)
        }
      }
      for (const [homeKey, summaries] of byHome) {
        next.set(
          botHomeFeedKey(hostId, homeKey),
          project(botHomeFeedAgentStatusEntries(summaries, homeKey))
        )
      }
    }
    const prev = cacheRef.current
    if (
      prev.feedsByHost === feedsByHost &&
      prev.values.size === next.size &&
      [...next].every(([key, value]) => same(prev.values.get(key), value))
    ) {
      prev.sessionIds = sessionIds
      return prev.values
    }
    cacheRef.current = { feedsByHost, values: next, sessionIds }
    return next
  }, [feedsByHost, project, same])

  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_HOME_FEED_MAP)
}
