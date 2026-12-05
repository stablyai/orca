// React hooks reading live session-status feed entries for bots whose homes live in another window.
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { botHostTarget, type BotRef } from '@/lib/bot-hosts'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type {
  AgentStatusEntry,
  AgentStatusState
} from '../../../../shared/agent-status/contracts/agent-status-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { WindowOwnershipSnapshot } from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  applyAgentPaneActivityFlags,
  createAgentPaneActivityFlags,
  rankWorktreeStatus,
  type WorktreeStatus
} from '../../../../shared/worktree/row-display/worktree-status-rollup'
import {
  agentStatusEntryFromSessionSummary,
  botHomeFeedAgentStatusEntries,
  EMPTY_FEED_AGENT_STATUS_ENTRIES,
  higherPriorityWorktreeStatus,
  rankBotFeedHomeStatus,
  sameFeedAgentStatusEntries
} from './bot-feed-home-status-projection'

export {
  agentStatusEntryFromSessionSummary,
  botHomeFeedAgentStatusEntries,
  EMPTY_FEED_AGENT_STATUS_ENTRIES,
  higherPriorityWorktreeStatus,
  rankBotFeedHomeStatus
}

const EMPTY_HOME_STATUS_MAP: ReadonlyMap<string, WorktreeStatus> = new Map()
const NO_SUBSCRIBE = (): (() => void) => () => {}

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
        return NO_SUBSCRIBE()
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
      feed && sessionId ? feed.subscribeSession(sessionId, listener) : NO_SUBSCRIBE(),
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

/** Live home statuses for every bot in `homes` whose home is owned by another window. */
export function useUnownedBotHomeFeedStatuses(
  homes: readonly { home: FolderWorkspace; bot: BotRef | null }[],
  ownershipSnapshot: WindowOwnershipSnapshot
): ReadonlyMap<string, WorktreeStatus> {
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
    statuses: ReadonlyMap<string, WorktreeStatus>
    sessionIds: Set<string>
  }>({ feedsByHost: new Map(), statuses: EMPTY_HOME_STATUS_MAP, sessionIds: new Set() })

  const subscribe = useCallback(
    (listener: () => void) => {
      if (feedsByHost.size === 0) {
        return NO_SUBSCRIBE()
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

  const getSnapshot = useCallback((): ReadonlyMap<string, WorktreeStatus> => {
    if (feedsByHost.size === 0) {
      return EMPTY_HOME_STATUS_MAP
    }
    const next = new Map<string, WorktreeStatus>()
    const sessionIds = new Set<string>()
    for (const { feed, homeKeys } of feedsByHost.values()) {
      const snapshot = feed.getSnapshot()
      for (const summary of snapshot.values()) {
        if (homeKeys.has(summary.workspaceId)) {
          sessionIds.add(summary.sessionId)
        }
      }
      for (const homeKey of homeKeys) {
        const entries = botHomeFeedAgentStatusEntries(snapshot, homeKey)
        const flags = createAgentPaneActivityFlags()
        for (const entry of entries) {
          if (!entry.sessionBoundary) {
            applyAgentPaneActivityFlags(flags, entry)
          }
        }
        next.set(homeKey, rankWorktreeStatus('inactive', flags))
      }
    }
    const prev = cacheRef.current
    if (
      prev.feedsByHost === feedsByHost &&
      prev.statuses.size === next.size &&
      [...next].every(([key, value]) => prev.statuses.get(key) === value)
    ) {
      prev.sessionIds = sessionIds
      return prev.statuses
    }
    cacheRef.current = { feedsByHost, statuses: next, sessionIds }
    return next
  }, [feedsByHost])

  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_HOME_STATUS_MAP)
}
