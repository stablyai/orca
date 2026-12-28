import { useState, useSyncExternalStore } from 'react'
import { readRequests } from '@/lib/bot-access-requests'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import type { AppState } from '@/store/types'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import {
  activityTabHostsOf,
  resolveActivityExecutionHostId
} from '@/lib/workspace/activity/activity-tab-hosts'
import { entryWithRuntimeOrchestration } from '@/store/slices/agent-status/projection/worktree-agent-row-orchestration'
import { worktreeCatalogConfirmsAbsence } from '@/store/slices/worktrees/listing/worktree-catalog-absence'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { chatPaneKeySessionId } from '#shared/agent-session/view/structured-agent-session-projection'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { tabHasLivePty } from '#shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import { attributedActivityTabContext } from '../events/activity-event-builder-context'
import { isOrphanedCompletedActivityChat } from '../events/activity-live-pane-builder'
import { isBotAgentRow, selectBotWorkspaceIdsKey } from './activity-inbox-bot-workspace'
import {
  isLiveAccessRequest,
  hasActivityInboxAgentAttention,
  hasActivityInboxBotAttention,
  readActivityInboxBotKeys,
  subscribeToBotsAndSeen
} from './activity-inbox'
import { useLiveAccessRequests } from './use-live-access-requests'
import { botsWithItemMarkedUnread } from './activity-inbox-bot-item-marks'

function isOrphanedActivityAgentRow(
  state: AppState,
  worktreeId: string,
  entry: AgentStatusEntry
): boolean {
  if (entry.state !== 'done' || chatPaneKeySessionId(entry.paneKey) === null) {
    return false
  }
  const tab =
    state.agentStatusByPaneKey.projection.row(entry.paneKey)?.tab ??
    attributedActivityTabContext(entry)?.tab
  if (!tab) {
    return false
  }
  const tabHosts =
    state.unifiedTabsByWorktree[worktreeId] &&
    activityTabHostsOf(state.unifiedTabsByWorktree[worktreeId])
  const executionHostId = resolveActivityExecutionHostId(tab.id, entry, tab.ptyId, tabHosts)
  if (executionHostId === undefined || state.getKnownWorktreeById(worktreeId, executionHostId)) {
    return false
  }
  const worktreeMap = getIndexedWorktreeMap(selectWorktreesByRepo(state))
  const rowEntry = entryWithRuntimeOrchestration(entry, state.runtimeAgentOrchestrationByPaneKey)
  return isOrphanedCompletedActivityChat({
    missingWorktree: worktreeCatalogConfirmsAbsence(state, worktreeId, executionHostId),
    isChatPane: true,
    entry,
    worktreeId,
    tabHostId: tabHosts?.get(tab.id),
    worktreeMap,
    repos: state.repos,
    hasLivePty: tabHasLivePty(state.ptyIdsByTabId, tab.id),
    orchestration: state.runtimeAgentOrchestrationByPaneKey?.[entry.paneKey],
    rowOrchestration: rowEntry.orchestration
  })
}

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
      _worktreeCatalogAuthorityByRepoHost: AppState['worktreeCatalogAuthorityByRepoHost'],
      _detectedWorktreesByRepo: ReturnType<typeof selectDetectedWorktreesByRepo>,
      _worktreesByRepo: ReturnType<typeof selectWorktreesByRepo>,
      _repos: AppState['repos'],
      _runtimeEnvironments: AppState['runtimeEnvironments'],
      _sshConnectionStates: AppState['sshConnectionStates'],
      _unifiedTabsByWorktree: AppState['unifiedTabsByWorktree']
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
        (id, entry) => isOrphanedActivityAgentRow(state, id, entry)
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
  const bots = enabled ? readBots() : []
  return (
    hasActivityInboxAgentAttention(
      state,
      getAgentStatusEpochNow(state.agentStatusEpoch),
      bots.length ? (id, entry) => isBotAgentRow(state, bots, id, entry) : null,
      (id, entry) => isOrphanedActivityAgentRow(state, id, entry)
    ) ||
    (enabled &&
      (hasActivityInboxBotAttention(enabled) ||
        readRequests().some((request) => isLiveAccessRequest(request)) ||
        createMarkedUnreadSelector()(
          state.botItemActivityMarks,
          readActivityInboxBotKeys(enabled)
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
      state.worktreeCatalogAuthorityByRepoHost,
      selectDetectedWorktreesByRepo(state),
      selectWorktreesByRepo(state),
      state.repos,
      state.runtimeEnvironments,
      state.sshConnectionStates,
      state.unifiedTabsByWorktree
    )
  )
  // Never useBots(): it would start a bots.list. The snapshot notifies only when its lists change.
  const botTasks = useSyncExternalStore(subscribeToBotsAndSeen, () =>
    hasActivityInboxBotAttention(botsEnabled)
  )
  // An item you re-marked unread is news again, though the bot's seen cursor has passed it; only for a bot
  // the inbox lists, as botTasks counts.
  const [selectMarkedUnread] = useState(createMarkedUnreadSelector)
  const countedBotKeys = useSyncExternalStore(subscribeToBotChanges, () =>
    readActivityInboxBotKeys(botsEnabled)
  )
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
