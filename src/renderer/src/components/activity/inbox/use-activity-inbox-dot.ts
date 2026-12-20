import { useCallback, useState, useSyncExternalStore } from 'react'
import { recomputeOn } from '@/lib/recompute-on'
import { readRequests } from '@/lib/bot-access-requests'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import type { AppState } from '@/store/types'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  isActivityWorkspaceVisible,
  isBotWorkspaceId,
  selectBotWorkspaceIdsKey,
  useActivityInboxHostFilterKey
} from './activity-inbox-bot-workspace'
import {
  isLiveAccessRequest,
  hasActivityInboxAgentAttention,
  hasActivityInboxBotAttention,
  readActivityInboxBotKeys,
  subscribeToBotsAndSeen
} from './activity-inbox'
import { useLiveAccessRequests } from './use-live-access-requests'
import { botsWithItemMarkedUnread } from './activity-inbox-bot-item-marks'

// Same-turn heartbeats keep the epoch, so they never rerun the scan; turn and freshness changes bump it.
const createAgentAttentionSelector = () =>
  createAgentStatusEpochSelector(
    (
      state: AppState,
      migrationUnsupportedByPtyId: AppState['migrationUnsupportedByPtyId'],
      acknowledgedAgentsByPaneKey: AppState['acknowledgedAgentsByPaneKey'],
      activityClearedAtByPaneKey: AppState['activityClearedAtByPaneKey'],
      runtimeAgentOrchestrationByPaneKey: AppState['runtimeAgentOrchestrationByPaneKey'],
      // Closing a tab can drop a pane's row without a status write.
      _rowOwnersRevision: number,
      ptyIdsByTabId: AppState['ptyIdsByTabId'],
      _unifiedTabsByWorktree: AppState['unifiedTabsByWorktree'],
      _terminalLayoutsByTabId: AppState['terminalLayoutsByTabId'],
      // Empty without bots. Only changes when the set of bot-owned workspaces changes.
      botWorkspaceKey: string,
      _hostFilterKey: string
    ) => {
      const bots = selectBotsEnabled(state) ? readBots() : []
      return hasActivityInboxAgentAttention(
        {
          agentStatusByPaneKey: state.agentStatusByPaneKey,
          migrationUnsupportedByPtyId,
          acknowledgedAgentsByPaneKey,
          activityClearedAtByPaneKey,
          runtimeAgentOrchestrationByPaneKey,
          ptyIdsByTabId
        },
        getAgentStatusEpochNow(state.agentStatusEpoch),
        botWorkspaceKey
          ? (worktreeId, entry, paneKey) =>
              isBotWorkspaceId(state, bots, worktreeId, entry, paneKey)
          : null,
        (worktreeId, entry, paneKey, ptyId) =>
          isActivityWorkspaceVisible(state, bots, worktreeId, entry, paneKey, ptyId)
      )
    }
  )

// Unrelated store writes keep the marks map, so they never rescan it.
function createMarkedUnreadSelector() {
  let lastMarks: AppState['botItemActivityMarks'] | null = null
  let lastKeys: string | null = null
  let last = ''
  return (marks: AppState['botItemActivityMarks'], countedBotKeys: string): string => {
    if (marks !== lastMarks || countedBotKeys !== lastKeys) {
      lastMarks = marks
      lastKeys = countedBotKeys
      last = botsWithItemMarkedUnread(
        marks,
        new Set(countedBotKeys ? countedBotKeys.split('\u0001') : [])
      ).join('\u0001')
    }
    return last
  }
}

export type ActivityInboxAttention = {
  /** An agent waits on you, or has an outcome you haven't read. */
  agents: boolean
  /** A bot's Needs you holds something new to you, or an access request waits on your decision. */
  bots: boolean
  /** The counted bots with an item re-marked unread, as one key; empty for none. */
  unreadMarkBotKeys: string
}

// One-off measurements use the same sources as the dot without subscribing to them.
export function readActivityInboxAttention(state: AppState): boolean {
  const enabled = selectBotsEnabled(state)
  const bots = enabled ? readBots() : []
  const botsVisibleHostIds = state.botsVisibleHostIds ?? null
  const now = Date.now()
  return (
    hasActivityInboxAgentAttention(
      state,
      getAgentStatusEpochNow(state.agentStatusEpoch),
      bots.length
        ? (id, entry, paneKey) => isBotWorkspaceId(state, bots, id, entry, paneKey)
        : null,
      (worktreeId, entry, paneKey, ptyId) =>
        isActivityWorkspaceVisible(state, bots, worktreeId, entry, paneKey, ptyId)
    ) ||
    (enabled &&
      (hasActivityInboxBotAttention(enabled, botsVisibleHostIds) ||
        readRequests().some((request) => isLiveAccessRequest(request, now, botsVisibleHostIds)) ||
        createMarkedUnreadSelector()(
          state.botItemActivityMarks,
          readActivityInboxBotKeys(enabled, botsVisibleHostIds)
        ) !== ''))
  )
}

/** What the Activity inbox has for you. Reads only what the renderer already holds; never fetches. */
export function useActivityInboxAttention(): ActivityInboxAttention {
  const [selectAgentAttention] = useState(createAgentAttentionSelector)
  const allBots = useSyncExternalStore(subscribeToBotChanges, readBots)
  const botsEnabled = useAppStore(selectBotsEnabled)
  const botsVisibleHostIds = useAppStoreKey('botsVisibleHostIds')
  const hostFilterKey = useActivityInboxHostFilterKey()
  const bots = botsEnabled && allBots.length > 0 ? allBots : null
  // Primitive key of bot-owned workspaces only, so unrelated worktree updates never re-scan panes.
  const botWorkspaceKey = useAppStoreWithHostStatuses((s, statuses) =>
    bots ? selectBotWorkspaceIdsKey(s, statuses, bots) : ''
  )
  const agents = useAppStore((state) =>
    selectAgentAttention(
      state,
      state.migrationUnsupportedByPtyId,
      state.acknowledgedAgentsByPaneKey,
      state.activityClearedAtByPaneKey,
      state.runtimeAgentOrchestrationByPaneKey,
      state.agentStatusByPaneKey.projection.rowOwnersRevision(),
      state.ptyIdsByTabId,
      state.unifiedTabsByWorktree,
      state.terminalLayoutsByTabId,
      botWorkspaceKey,
      hostFilterKey
    )
  )
  // Never useBots(): it would start a bots.list. The snapshot notifies only when its lists change.
  const readBotTasks = useCallback(
    () =>
      recomputeOn([hostFilterKey], () =>
        hasActivityInboxBotAttention(botsEnabled, botsVisibleHostIds)
      ),
    [botsEnabled, botsVisibleHostIds, hostFilterKey]
  )
  const botTasks = useSyncExternalStore(subscribeToBotsAndSeen, readBotTasks)
  // An item you re-marked unread is news again, though the bot's seen cursor has passed it; only for a bot
  // the inbox lists, as botTasks counts.
  const [selectMarkedUnread] = useState(createMarkedUnreadSelector)
  const readCountedBotKeys = useCallback(
    () =>
      recomputeOn([hostFilterKey], () => readActivityInboxBotKeys(botsEnabled, botsVisibleHostIds)),
    [botsEnabled, botsVisibleHostIds, hostFilterKey]
  )
  const countedBotKeys = useSyncExternalStore(subscribeToBotChanges, readCountedBotKeys)
  const unreadMarkBotKeys = useAppStoreKey('botItemActivityMarks', (botItemActivityMarks) =>
    selectMarkedUnread(botItemActivityMarks, countedBotKeys)
  )
  // A request is a to-do: it lights the dot until it is decided or expires.
  const access = useLiveAccessRequests().length > 0
  return {
    agents,
    bots: botsEnabled && (botTasks || unreadMarkBotKeys !== '' || access),
    unreadMarkBotKeys: botsEnabled ? unreadMarkBotKeys : ''
  }
}
