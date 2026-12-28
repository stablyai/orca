import { useEffect, useState, useSyncExternalStore } from 'react'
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
  createOrphanedActivityRowCheck,
  isOrphanedActivityAgentRow
} from '../events/activity-orphaned-chat'
import { isBotAgentRow, selectBotWorkspaceIdsKey } from './activity-inbox-bot-workspace'
import {
  isLiveAccessRequest,
  hasActivityInboxAgentAttention,
  readActivityInboxNewsBotKeys,
  readActivityInboxBotKeys,
  subscribeToBotsAndSeen
} from './activity-inbox'
import { useLiveAccessRequests } from './use-live-access-requests'
import { botsWithItemMarkedUnread } from './activity-inbox-bot-item-marks'
import { recomputeOn } from '@/lib/recompute-on'
import { appStoreActions } from '@/store/actions'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  currentActivitySourceKeys,
  readActivitySessionRootsVersion,
  subscribeActivitySessionRoots
} from './activity-session-roots'
import {
  hiddenActivityRows,
  isHiddenBot,
  requestHiddenChatRoots
} from './activity-source-hidden-rows'

// Same-turn heartbeats keep the epoch, so they never rerun the scan; turn and freshness changes bump it.
function createAgentAttentionSelector() {
  const orphanedRows = createOrphanedActivityRowCheck()
  const select = createAgentStatusEpochSelector(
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
      _orphanedRowsRevision: number,
      hiddenSources: readonly string[],
      // A chat's root arriving can hide its row.
      _rootsVersion: number,
      // Moving a project or folder, or a workspace list landing, can hide or show rows.
      ..._hiddenPathInputs: unknown[]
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
        botWorkspaceKey ? (id, entry) => isBotAgentRow(state, readBots(), id, entry) : null,
        orphanedRows.startScan(state),
        // As the list: with Bots off, a bot's workspace is its project's.
        hiddenActivityRows(state, botWorkspaceKey ? readBots() : [], hiddenSources)
      )
  )
  return (
    state: AppState,
    botWorkspaceKey: string,
    hiddenSources: readonly string[],
    rootsVersion: number
  ): boolean =>
    select(
      state,
      state.migrationUnsupportedByPtyId,
      state.acknowledgedAgentsByPaneKey,
      state.activityClearedAtByPaneKey,
      state.runtimeAgentOrchestrationByPaneKey,
      state.agentStatusByPaneKey.projection.rowOwnersRevision(),
      state.ptyIdsByTabId,
      botWorkspaceKey,
      orphanedRows.revision(state),
      hiddenSources,
      rootsVersion,
      ...(hiddenSources.length > 0
        ? [
            state.repos,
            state.projectGroups,
            selectFolderWorkspaces(state),
            selectWorktreesByRepo(state),
            selectDetectedWorktreesByRepo(state)
          ]
        : [])
    )
}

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

function joinedBotKeys(...lists: readonly string[]): string {
  return [...new Set(lists.flatMap((keys) => (keys ? keys.split('\u0001') : [])))].join('\u0001')
}

export type ActivityInboxAttention = {
  /** An agent waits on you, or has an outcome you haven't read. */
  agents: boolean
  /** An access request waits on your decision. */
  access: boolean
  /** The bots whose Needs you holds something new to you, or an item re-marked unread, as one key. */
  newsBotKeys: string
  /** A chat is hidden, so those bots' news may be only its own. */
  hidesSessions: boolean
  /** The counted bots with an item re-marked unread, as one key; empty for none. */
  unreadMarkBotKeys: string
}

// One-off measurements use the same sources as the dot without subscribing to them.
export function readActivityInboxAttention(state: AppState): boolean {
  const enabled = selectBotsEnabled(state)
  const bots = enabled ? readBots() : []
  const hidden = state.activityInboxHiddenSources
  const hiddenBot = isHiddenBot(hidden)
  return (
    hasActivityInboxAgentAttention(
      state,
      getAgentStatusEpochNow(state.agentStatusEpoch),
      bots.length ? (id, entry) => isBotAgentRow(state, bots, id, entry) : null,
      (id, entry) => isOrphanedActivityAgentRow(state, id, entry),
      hiddenActivityRows(state, bots, hidden)
    ) ||
    (enabled &&
      (readActivityInboxNewsBotKeys(enabled, hiddenBot) !== '' ||
        readRequests().some(
          (request) =>
            isLiveAccessRequest(request) &&
            !hiddenBot({ hostId: request.hostId, id: request.botId })
        ) ||
        createMarkedUnreadSelector()(
          state.botItemActivityMarks,
          readActivityInboxBotKeys(enabled, hiddenBot)
        ) !== ''))
  )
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
  const hiddenSources = useAppStoreKey('activityInboxHiddenSources')
  const hiddenBot = isHiddenBot(hiddenSources)
  const rootsVersion = useSyncExternalStore(
    subscribeActivitySessionRoots,
    readActivitySessionRootsVersion
  )
  const rowOwners = useAppStoreKey('agentStatusByPaneKey', (statuses) =>
    statuses.projection.rowOwnersRevision()
  )
  useEffect(
    () =>
      recomputeOn([rowOwners], () => requestHiddenChatRoots(useAppStore.getState(), hiddenSources)),
    [hiddenSources, rowOwners]
  )
  // Saved under the root once it is known: after a later /clear only the root still names the chat.
  useEffect(
    () =>
      recomputeOn([rootsVersion], () => {
        const current = currentActivitySourceKeys(hiddenSources)
        if (current !== hiddenSources) {
          appStoreActions.setActivityInboxHiddenSources(current)
        }
      }),
    [hiddenSources, rootsVersion]
  )
  const agents = useAppStoreWithHostStatuses((state) =>
    selectAgentAttention(state, botWorkspaceKey, hiddenSources, rootsVersion)
  )
  // Never useBots(): it would start a bots.list. The snapshot notifies only when its lists change.
  const newsBotKeys = useSyncExternalStore(subscribeToBotsAndSeen, () =>
    readActivityInboxNewsBotKeys(botsEnabled, hiddenBot)
  )
  // An item you re-marked unread is news again, though the bot's seen cursor has passed it; only for a bot
  // the inbox lists, as newsBotKeys counts.
  const [selectMarkedUnread] = useState(createMarkedUnreadSelector)
  const countedBotKeys = useSyncExternalStore(subscribeToBotChanges, () =>
    readActivityInboxBotKeys(botsEnabled, hiddenBot)
  )
  const unreadMarkBotKeys = useAppStoreKey('botItemActivityMarks', (botItemActivityMarks) =>
    selectMarkedUnread(botItemActivityMarks, countedBotKeys)
  )
  // A request is a to-do: it lights the dot until it is decided or expires.
  const access = useLiveAccessRequests().some(
    (request) => !hiddenBot({ hostId: request.hostId, id: request.botId })
  )
  return {
    agents,
    access: botsEnabled && access,
    newsBotKeys: botsEnabled ? joinedBotKeys(newsBotKeys, unreadMarkBotKeys) : '',
    hidesSessions: hiddenSources.some((key) => key.startsWith('session:')),
    unreadMarkBotKeys: botsEnabled ? unreadMarkBotKeys : ''
  }
}
