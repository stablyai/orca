import { useMemo, useState, useSyncExternalStore } from 'react'
import { readRequests } from '@/lib/bot-access-requests'
import { useAppStore } from '@/store'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import type { HostedOwnerMessage } from '@/lib/owner-messages/owner-messages'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import type { AppState } from '@/store/types'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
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
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { activityChatSessionHost, pickFields } from './activity-source-keys'
import { hiddenActivityRows, isHiddenBot, shownOwnerMessage } from './activity-source-hidden-rows'
import { MESSAGE_SOURCE_KEYS } from './activity-inbox-message-source'

const getAppStoreState = (): AppState => useAppStore.getState()
// A message's bot comes from its workspace's folder lineage, so moving a workspace changes what is hidden.
const MESSAGE_VISIBILITY_KEYS = [
  ...MESSAGE_SOURCE_KEYS,
  'worktreeLineageById',
  'crossStoreLineageByStoreKey',
  'ownLineageInstallationId',
  'pendingSidebarParents',
  'workspaceLineageByChildKey'
] as const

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
      // Null while nothing is hidden. Moving a project, folder or group, or a workspace list landing, moves rows.
      _repos: AppState['repos'] | null,
      _projectGroups: AppState['projectGroups'] | null,
      _folderWorkspaces: AppState['folderWorkspaces'] | null,
      _worktreesByRepo: AppState['worktreesByRepo'] | null,
      _detectedWorktreesByRepo: AppState['detectedWorktreesByRepo'] | null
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
        {
          isBotRow: botWorkspaceKey
            ? (id, entry) => isBotAgentRow(state, readBots(), id, entry)
            : null,
          isOrphanedRow: orphanedRows.startScan(state),
          // As the list: with Bots off, a bot's workspace is its project's.
          isHiddenRow: hiddenActivityRows(state, botWorkspaceKey ? readBots() : [], hiddenSources)
        }
      )
  )
  return (state: AppState, botWorkspaceKey: string, hiddenSources: readonly string[]): boolean => {
    const hiding = hiddenSources.length > 0
    return select(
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
      hiding ? state.repos : null,
      hiding ? state.projectGroups : null,
      hiding ? selectFolderWorkspaces(state) : null,
      hiding ? selectWorktreesByRepo(state) : null,
      hiding ? selectDetectedWorktreesByRepo(state) : null
    )
  }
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

let loudBotKeys = ''
const loudListeners = new Set<() => void>()

export function setActivityInboxLoudBotKeys(keys: string): void {
  if (keys !== loudBotKeys) {
    loudBotKeys = keys
    loudListeners.forEach((listener) => listener())
  }
}

const readLoudBotKeys = (): string => loudBotKeys

function subscribeLoudBotKeys(listener: () => void): () => void {
  loudListeners.add(listener)
  return () => loudListeners.delete(listener)
}

/** Bots with news on a host with a hidden chat must be read to tell; the rest light the dot as they are. */
function botNewsAttention(
  newsBotKeys: string,
  hidden: readonly string[],
  bots: readonly Bot[],
  loud: string
): { lit: boolean; checkBotKeys: string } {
  const news = newsBotKeys ? newsBotKeys.split('\u0001') : []
  const hosts = new Set(news.length ? hidden.map(activityChatSessionHost) : [])
  const check = new Set(
    bots.filter((bot) => hosts.has(bot.hostId) && news.includes(botRefKey(bot))).map(botRefKey)
  )
  const loudKeys = new Set(loud.split('\u0001'))
  return {
    lit: news.some((key) => !check.has(key) || loudKeys.has(key)),
    checkBotKeys: [...check].join('\u0001')
  }
}

export type ActivityInboxAttention = {
  hasActivity: boolean
  checkBotKeys: string
  /** The counted bots with an item re-marked unread, as one key; empty for none. */
  unreadMarkBotKeys: string
  isShownMessage: ((hosted: HostedOwnerMessage) => boolean) | null
}

// One-off measurements use the same sources as the dot without subscribing to them.
export function readActivityInboxAttention(state: AppState): boolean {
  const enabled = selectBotsEnabled(state)
  const bots = enabled ? readBots() : []
  const hidden = state.activityInboxHiddenSources
  const hiddenBot = isHiddenBot(hidden)
  if (
    hasActivityInboxAgentAttention(state, getAgentStatusEpochNow(state.agentStatusEpoch), {
      isBotRow: bots.length ? (id, entry) => isBotAgentRow(state, bots, id, entry) : null,
      isOrphanedRow: (id, entry) => isOrphanedActivityAgentRow(state, id, entry),
      isHiddenRow: hiddenActivityRows(state, bots, hidden)
    })
  ) {
    return true
  }
  if (!enabled) {
    return false
  }
  const news = joinedBotKeys(
    readActivityInboxNewsBotKeys(enabled, hiddenBot),
    createMarkedUnreadSelector()(
      state.botItemActivityMarks,
      readActivityInboxBotKeys(enabled, hiddenBot)
    )
  )
  return (
    readRequests().some((request) => isLiveAccessRequest(request)) ||
    botNewsAttention(news, hidden, bots, loudBotKeys).lit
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
  const agents = useAppStoreWithHostStatuses((state) =>
    selectAgentAttention(state, botWorkspaceKey, hiddenSources)
  )
  // Never useBots(): it would start a bots.list. The snapshot notifies only when its lists change.
  const newsBotKeys = useSyncExternalStore(subscribeToBotsAndSeen, () =>
    readActivityInboxNewsBotKeys(botsEnabled, hiddenBot)
  )
  // An item you re-marked unread is news again, though the bot's seen cursor has passed it; only for a bot
  // the inbox lists, as the news keys count.
  const [selectMarkedUnread] = useState(createMarkedUnreadSelector)
  const countedBotKeys = useSyncExternalStore(subscribeToBotChanges, () =>
    readActivityInboxBotKeys(botsEnabled, hiddenBot)
  )
  const unreadMarkBotKeys = useAppStoreKey('botItemActivityMarks', (botItemActivityMarks) =>
    selectMarkedUnread(botItemActivityMarks, countedBotKeys)
  )
  // A request is a to-do: it lights the dot until it is decided or expires, whatever is hidden.
  const access = useLiveAccessRequests().length > 0
  const loud = useSyncExternalStore(subscribeLoudBotKeys, readLoudBotKeys)
  const news = useMemo(
    () =>
      botNewsAttention(
        botsEnabled ? joinedBotKeys(newsBotKeys, unreadMarkBotKeys) : '',
        hiddenSources,
        allBots,
        loud
      ),
    [botsEnabled, newsBotKeys, unreadMarkBotKeys, hiddenSources, allBots, loud]
  )
  const messageCatalog = useAppStoreFieldsWhen(
    hiddenSources.length > 0,
    MESSAGE_VISIBILITY_KEYS,
    pickFields,
    null
  )
  const isShownMessage = useMemo(
    () =>
      messageCatalog &&
      shownOwnerMessage(getAppStoreState(), botsEnabled ? allBots : [], hiddenSources),
    [messageCatalog, botsEnabled, allBots, hiddenSources]
  )
  return {
    hasActivity: agents || (botsEnabled && access) || news.lit,
    checkBotKeys: news.checkBotKeys,
    unreadMarkBotKeys: botsEnabled ? unreadMarkBotKeys : '',
    isShownMessage
  }
}
