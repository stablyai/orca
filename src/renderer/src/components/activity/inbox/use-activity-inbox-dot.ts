import { useState, useSyncExternalStore } from 'react'
import { readRequests } from '@/lib/bot-access-requests'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import type { AppState } from '@/store/types'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { isBotWorkspaceId, selectBotWorkspaceIdsKey } from './activity-inbox-bot-workspace'
import {
  isLiveAccessRequest,
  hasActivityInboxAgentAttention,
  hasActivityInboxBotAttention,
  readActivityInboxBotKeys,
  subscribeToBotsAndSeen
} from './activity-inbox'
import { useLiveAccessRequests } from './use-live-access-requests'
import { botsWithItemMarkedUnread } from './activity-inbox-bot-item-marks'
import {
  hasActivityInboxHostFilter,
  isActivityInboxWorktreeIdHostVisible,
  resolveActivityInboxHostScope,
  useActivityInboxHostScope,
  type ResolvedActivityInboxHostScope
} from './activity-inbox-host-filter'

const NO_BOTS = [] as const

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
      // Empty without bots. Only changes when the set of bot-owned workspaces changes.
      botWorkspaceKey: string,
      hostScope: ResolvedActivityInboxHostScope
    ) =>
      hasActivityInboxAgentAttention(
        {
          agentStatusByPaneKey: state.agentStatusByPaneKey,
          migrationUnsupportedByPtyId,
          acknowledgedAgentsByPaneKey,
          activityClearedAtByPaneKey,
          runtimeAgentOrchestrationByPaneKey,
          ptyIdsByTabId
        },
        getAgentStatusEpochNow(state.agentStatusEpoch),
        botWorkspaceKey ? (worktreeId) => isBotWorkspaceId(state, readBots(), worktreeId) : null,
        hasActivityInboxHostFilter(hostScope)
          ? (worktreeId, paneKey, entry, ptyId) =>
              isActivityInboxWorktreeIdHostVisible(
                state,
                botWorkspaceKey ? readBots() : NO_BOTS,
                worktreeId,
                hostScope,
                paneKey,
                entry,
                ptyId
              )
          : null
      )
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
  const bots = enabled ? readBots() : NO_BOTS
  const hostScope = resolveActivityInboxHostScope({
    botsVisibleHostIds: state.botsVisibleHostIds,
    visibleWorkspaceHostIds: state.visibleWorkspaceHostIds,
    workspaceHostScope: state.workspaceHostScope
  })
  return (
    hasActivityInboxAgentAttention(
      state,
      getAgentStatusEpochNow(state.agentStatusEpoch),
      bots.length ? (id) => isBotWorkspaceId(state, bots, id) : null,
      hasActivityInboxHostFilter(hostScope)
        ? (id, paneKey, entry, ptyId) =>
            isActivityInboxWorktreeIdHostVisible(state, bots, id, hostScope, paneKey, entry, ptyId)
        : null
    ) ||
    (enabled &&
      (hasActivityInboxBotAttention(enabled, hostScope.botsVisibleHostIds) ||
        readRequests().some((request) =>
          isLiveAccessRequest(request, Date.now(), hostScope.botsVisibleHostIds)
        ) ||
        createMarkedUnreadSelector()(
          state.botItemActivityMarks,
          readActivityInboxBotKeys(enabled, hostScope.botsVisibleHostIds)
        ) !== ''))
  )
}

/** What the Activity inbox has for you. Reads only what the renderer already holds; never fetches. */
export function useActivityInboxAttention(): ActivityInboxAttention {
  const [selectAgentAttention] = useState(createAgentAttentionSelector)
  const allBots = useSyncExternalStore(subscribeToBotChanges, readBots)
  const botsEnabled = useAppStore(selectBotsEnabled)
  const hostScope = useActivityInboxHostScope()
  const botsVisibleHostIds = hostScope.botsVisibleHostIds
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
      botWorkspaceKey,
      hostScope
    )
  )
  // Never useBots(): it would start a bots.list. The snapshot notifies only when its lists change.
  const botTasks = useSyncExternalStore(subscribeToBotsAndSeen, () =>
    hasActivityInboxBotAttention(botsEnabled, botsVisibleHostIds)
  )
  // An item you re-marked unread is news again, though the bot's seen cursor has passed it; only for a bot
  // the inbox lists, as botTasks counts.
  const [selectMarkedUnread] = useState(createMarkedUnreadSelector)
  const countedBotKeys = useSyncExternalStore(subscribeToBotChanges, () =>
    readActivityInboxBotKeys(botsEnabled, botsVisibleHostIds)
  )
  const unreadMarkBotKeys = useAppStoreKey('botItemActivityMarks', (botItemActivityMarks) =>
    selectMarkedUnread(botItemActivityMarks, countedBotKeys)
  )
  // A request is a to-do: it lights the dot until it is decided or expires.
  const access = useLiveAccessRequests(botsVisibleHostIds).length > 0
  return {
    agents,
    bots: botsEnabled && (botTasks || unreadMarkBotKeys !== '' || access),
    unreadMarkBotKeys: botsEnabled ? unreadMarkBotKeys : ''
  }
}
