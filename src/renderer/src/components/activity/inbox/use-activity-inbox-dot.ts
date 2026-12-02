import { useState, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import type { AppState } from '@/store/types'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { isBotWorkspaceId, selectBotWorkspaceIdsKey } from './activity-inbox-bot-workspace'
import {
  hasActivityInboxAgentAttention,
  hasActivityInboxBotAttention,
  readActivityInboxBotKeys,
  subscribeToBotsAndSeen
} from './activity-inbox'
import { useLiveAccessRequests } from './use-live-access-requests'
import { hasBotItemMarkedUnread } from './activity-inbox-bot-item-marks'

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
      botWorkspaceKey: string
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
        botWorkspaceKey ? (worktreeId) => isBotWorkspaceId(state, readBots(), worktreeId) : null
      )
  )

// Unrelated store writes keep the marks map, so they never rescan it.
function createMarkedUnreadSelector() {
  let lastMarks: AppState['botItemActivityMarks'] | null = null
  let lastKeys: string | null = null
  let last = false
  return (marks: AppState['botItemActivityMarks'], countedBotKeys: string): boolean => {
    if (marks !== lastMarks || countedBotKeys !== lastKeys) {
      lastMarks = marks
      lastKeys = countedBotKeys
      last = hasBotItemMarkedUnread(
        marks,
        new Set(countedBotKeys ? countedBotKeys.split('\u0001') : [])
      )
    }
    return last
  }
}

export type ActivityInboxAttention = {
  /** An agent waits on you, or has an outcome you haven't read. */
  agents: boolean
  /** A bot's Needs you holds something new to you, or an access request waits on your decision. */
  bots: boolean
}

/** What the Activity inbox has for you. Reads only what the renderer already holds; never fetches. */
export function useActivityInboxAttention(): ActivityInboxAttention {
  const [selectAgentAttention] = useState(createAgentAttentionSelector)
  const allBots = useSyncExternalStore(subscribeToBotChanges, readBots)
  const botsEnabled = useAppStore(selectBotsEnabled)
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
      botWorkspaceKey
    )
  )
  // Never useBots(): it would start a bots.list. The snapshot notifies only when its lists change.
  const botTasks = useSyncExternalStore(subscribeToBotsAndSeen, () =>
    hasActivityInboxBotAttention(botsEnabled)
  )
  // An item you re-marked unread is news again, though the bot's seen cursor has passed it; only for a bot
  // the inbox lists, as botTasks counts, since marks are pruned only while the inbox is open.
  const [selectMarkedUnread] = useState(createMarkedUnreadSelector)
  const countedBotKeys = useSyncExternalStore(subscribeToBotChanges, () =>
    readActivityInboxBotKeys(botsEnabled)
  )
  const markedUnread = useAppStore((state) =>
    selectMarkedUnread(state.botItemActivityMarks, countedBotKeys)
  )
  // A request is a to-do: it lights the dot until it is decided or expires.
  const access = useLiveAccessRequests().length > 0
  return { agents, bots: botsEnabled && (botTasks || markedUnread || access) }
}

/** The rail's dot: anything at all in the inbox. */
export function useActivityInboxDot(): boolean {
  const { agents, bots } = useActivityInboxAttention()
  return agents || bots
}
