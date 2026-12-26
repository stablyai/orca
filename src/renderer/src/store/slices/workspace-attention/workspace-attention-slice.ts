import type { StateCreator } from 'zustand'
import { chatPaneAddressTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentAttentionUnreadReason } from '@/attention/agent-attention-contract'
import type { AppState } from '../../types'
import type { WorkspaceAttentionSlice } from './workspace-attention-contract'
import {
  collectRemovedAttention,
  dismissReadNotifications,
  sameMarkers,
  type RemovedAttention
} from './attention-removal-follow-up'
import { removePanesAttention, removeTabsAttention } from './subject-attention-transitions'
import {
  markWorkspaceUnreadFlag,
  settleWorkspaceUnreadFlag,
  noteWorkspaceRead
} from './workspace-unread-flag'
import { forgetMarkerRaise, holdFlagAgain, noteMarkerRaisesOpened } from './workspace-marker-raises'
import { isWorkspaceFlagSet, onScreenHostId } from './workspace-unread-flag-reads'
import { isTabMarkedUnreadByUser, paneKeyTabId } from './workspace-live-markers'
import { workspaceAgentPaneKeys } from './workspace-agent-pane-index'
import {
  workspaceMarkerTabIdsForHost,
  workspaceMarkerPaneKeysForHost
} from './workspace-marker-host'
import {
  composeWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '../../../../../shared/worktree/host-qualified-identity'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { getAgentPaneExecutionHost } from '../agent-status/pane-authority/agent-pane-execution-host'
import { isExecutionHostForWorktree } from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import { isTabOnScreen } from '@/attention/agent-auto-ack-targets'
import { isWorkspaceNotificationMutedBySidebarFilters } from '@/attention/hidden-workspace-notification-mute'
import {
  executionHostIdForNotificationOwner,
  readBotWorkspacePlace,
  terminalBellBotSpawnedNews
} from '@/attention/bot-spawned-agent'
import { resolveTerminalNotificationOwner } from '@/attention/notification-subject-owner'
import { isBotSpawnedNewsMuted } from '../../../../../shared/bots/work/bot-spawned-agent-mute'
import { canonicalOrchestrationForRow } from '@/runtime/agent-orchestration/visible-agent-orchestration'
import { runtimeStatusSubscriptionsFor } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import { getTerminalTabOwnerWorktreeId } from '../../terminals/ownership/terminal-tab-owner-index'
import { omitRecordKeys } from '../worktrees/teardown/record-key-omission'
import { hasUnreadAgentSessionTab } from '@/store/slices/workspace-attention/unread-agent-session-membership'

const emptyTerminalTabs: AppState['tabsByWorktree'] = {}

export const createWorkspaceAttentionSlice: StateCreator<
  AppState,
  [],
  [],
  WorkspaceAttentionSlice
> = (set, get, api) => {
  const markTabUnread = (tabId: string, reason: AgentAttentionUnreadReason): void => {
    holdFlagAgain(set, tabId)
    const state = get()
    if (
      state.unreadTerminalTabs[tabId] &&
      (reason !== 'manual-mark-unread' || isTabMarkedUnreadByUser(state, tabId))
    ) {
      return
    }
    // Terminal tab IDs and structured-chat unified IDs both own markers; SortableTab/findRenamableUnifiedTab use the same pair.
    const ownsTab =
      getTerminalTabOwnerWorktreeId(state.tabsByWorktree ?? emptyTerminalTabs, tabId) !== null ||
      hasUnreadAgentSessionTab(state.unifiedTabsByWorktree, tabId)
    if (!ownsTab) {
      return
    }
    // Why: a marker stays until its tab is read on screen, Marked as read, or closed.
    set((s) => ({ unreadTerminalTabs: { ...s.unreadTerminalTabs, [tabId]: reason } }))
  }
  const markCompletionUnread = (paneKey: string, reason: AgentAttentionUnreadReason): void => {
    holdFlagAgain(set, paneKey)
    set((s) =>
      s.unreadAgentCompletionPanes[paneKey]
        ? s
        : { unreadAgentCompletionPanes: { ...s.unreadAgentCompletionPanes, [paneKey]: reason } }
    )
  }
  /** Removes every marker of the tabs and dismisses their panes' notifications. */
  const removeAndDismiss = (
    tabIds: Iterable<string>,
    panes?: { keys: ReadonlySet<string> } | { ofTabs: Iterable<string> },
    notificationPaneKeys?: (keys: Iterable<string>) => Set<string>
  ): RemovedAttention | null => {
    const before = get()
    set((s) => {
      const next =
        panes && 'keys' in panes
          ? {
              unreadTerminalTabs: omitRecordKeys(s.unreadTerminalTabs, new Set(tabIds)),
              ...removePanesAttention(s, panes.keys)
            }
          : removeTabsAttention(s, tabIds, panes?.ofTabs)
      return sameMarkers(s, next) ? s : next
    })
    const removed = collectRemovedAttention(before, get())
    if (removed) {
      dismissReadNotifications(
        notificationPaneKeys ? notificationPaneKeys(removed.paneKeys) : removed.paneKeys
      )
    }
    return removed
  }
  const setWorkspacesMarkedUnreadByUser = (
    identities: readonly HostScopedWorktreeKey[],
    marked: boolean
  ): void =>
    set((s) => {
      const changed = identities.filter(
        (identity) => Boolean(s.workspacesMarkedUnreadByUser[identity]) !== marked
      )
      if (changed.length === 0) {
        return s
      }
      const next = { ...s.workspacesMarkedUnreadByUser }
      for (const identity of changed) {
        if (marked) {
          next[identity] = true
        } else {
          delete next[identity]
        }
      }
      return { workspacesMarkedUnreadByUser: next }
    })

  return {
    unreadTerminalTabs: {},
    unreadAgentCompletionPanes: {},
    markTerminalBell: ({ worktreeId, tabId, paneKey, workspaceOwner }) => {
      // Why: a bell on the tab on screen is already read; marking it would persist the flag
      // true then false, and a remote owner turns each persist into an RPC.
      if (isTabOnScreen(get(), worktreeId, tabId, 'terminal')) {
        return
      }
      // Why here too: the bell's marker is written before its delayed banner reaches the attention policy.
      const state = get()
      const statuses = runtimeStatusSubscriptionsFor(api).readStatuses()
      if (isWorkspaceNotificationMutedBySidebarFilters(state, statuses, worktreeId)) {
        return
      }
      if (
        isBotSpawnedNewsMuted(
          terminalBellBotSpawnedNews(state, paneKey),
          () =>
            readBotWorkspacePlace(state, worktreeId, {
              statuses,
              executionHostId: executionHostIdForNotificationOwner(
                resolveTerminalNotificationOwner(state, worktreeId, { paneKey, workspaceOwner })
              )
            }),
          () => canonicalOrchestrationForRow(state, paneKey)
        )
      ) {
        return
      }
      markWorkspaceUnreadFlag(set, get, worktreeId)
      markTabUnread(tabId, 'terminal-bell')
    },
    markAgentAttentionUnread: ({ workspaceId, subjectKey, reason }) => {
      markWorkspaceUnreadFlag(set, get, workspaceId)
      if (subjectKey === null) {
        return
      }
      markCompletionUnread(subjectKey, reason)
    },
    setTabUnreadByUser: ({ worktreeId, tabId, sessionId }, isUnread) => {
      if (isUnread) {
        markWorkspaceUnreadFlag(set, get, worktreeId, true)
        markTabUnread(tabId, 'manual-mark-unread')
        return
      }
      const paneTabId = sessionId === undefined ? tabId : chatPaneAddressTabId(sessionId)
      const removed = removeAndDismiss([tabId], { ofTabs: [paneTabId] })
      settleWorkspaceUnreadFlag(set, get, worktreeId, 'markers')
      // A completion can outlive its agent's status row; its host still needs the read.
      const paneKeys = new Set([
        ...(removed?.paneKeys ?? []),
        ...workspaceAgentPaneKeys(get(), worktreeId).filter(
          (paneKey) => paneKeyTabId(paneKey) === paneTabId
        )
      ])
      if (paneKeys.size > 0) {
        get().acknowledgeAgents([...paneKeys], undefined, 'explicit')
      }
    },
    readOnScreenAttention: (
      { workspaceIds, targets: shown },
      { screenArrived, returnedTabIds, markersRead }
    ) => {
      // Marking a tab on screen would otherwise be undone by the next scan, or by another split.
      const targets = shown.filter(
        ({ tabId }) => returnedTabIds?.has(tabId) || !isTabMarkedUnreadByUser(get(), tabId)
      )
      // Arriving fulfils "come back to this", even while other tabs still hold markers.
      if (screenArrived) {
        const state = get()
        const arrivals = workspaceIds.flatMap((id) => {
          const host = onScreenHostId(state, id) ?? getResolvedExecutionHostIdForWorktree(state, id)
          return host
            ? [
                {
                  identity: composeWorktreeHostIdentity(host, id),
                  unread: isWorkspaceFlagSet(state, id, host)
                }
              ]
            : []
        })
        setWorkspacesMarkedUnreadByUser(
          arrivals.map(({ identity }) => identity),
          false
        )
        const pending = arrivals.filter(({ unread }) => unread)
        if (pending.length > 0) {
          // Arrival consumes the original flag; remaining markers now own its settlement.
          set((s) => ({
            workspaceUnreadRaisedByMarkers: {
              ...s.workspaceUnreadRaisedByMarkers,
              ...Object.fromEntries(
                pending.map(({ identity }) => [
                  identity,
                  s.workspaceUnreadRaisedByMarkers[identity] ?? 'pending'
                ])
              )
            }
          }))
        }
      }
      // Agent acknowledgement may already have removed this scan's completion markers.
      if (
        removeAndDismiss(
          targets.map((target) => target.tabId),
          {
            // A chat's pane markers sit under its conversation address; its tab id may be another's.
            ofTabs: targets.map((target) =>
              target.sessionId === undefined ? target.tabId : chatPaneAddressTabId(target.sessionId)
            )
          }
        ) !== null ||
        markersRead ||
        screenArrived
      ) {
        for (const workspaceId of workspaceIds) {
          settleWorkspaceUnreadFlag(
            set,
            get,
            workspaceId,
            screenArrived ? 'arrival' : 'markers',
            onScreenHostId(get(), workspaceId)
          )
        }
      }
    },
    workspaceUnreadRaisedByMarkers: {},
    noteWorkspaceOpenedOnRuntime: (worktreeId, environmentId) =>
      noteMarkerRaisesOpened(set, get, worktreeId, environmentId),
    unreadMarkersReadElsewhere: {},
    workspacesMarkedUnreadByUser: {},
    setWorkspaceUnreadByUser: (worktreeId, isUnread, executionHostId) => {
      setWorkspacesMarkedUnreadByUser(
        [composeWorktreeHostIdentity(executionHostId, worktreeId)],
        isUnread
      )
      // The user owns the flag now: a later marker's removal must not lower their mark.
      forgetMarkerRaise(set, get, worktreeId, { evenIfFlagged: true, executionHostId })
      if (isUnread) {
        void get().updateWorktreeMeta(worktreeId, { isUnread }, { executionHostId })
        return
      }
      noteWorkspaceRead(worktreeId)
      const before = get()
      const hostPanes = (keys: Iterable<string>) =>
        workspaceMarkerPaneKeysForHost(before, worktreeId, executionHostId, keys)
      const removed = removeAndDismiss(
        workspaceMarkerTabIdsForHost(before, worktreeId, executionHostId),
        {
          keys: hostPanes(Object.keys(before.unreadAgentCompletionPanes))
        },
        hostPanes
      )
      void get().updateWorktreeMeta(worktreeId, { isUnread }, { executionHostId })
      // Mark read reads the agents too, or their lines keep the dot the user just cleared.
      // Journal-positioned chat alerts retire only with this explicit read that bounds them.
      const paneKeys = new Set([
        ...(removed?.paneKeys ?? []),
        ...workspaceAgentPaneKeys(get(), worktreeId)
      ])
      const state = get()
      // One index per action: a lookup per pane is O(tabs × panes) for a workspace with many tabs.
      const tabsById = new Map((state.tabsByWorktree[worktreeId] ?? []).map((tab) => [tab.id, tab]))
      const stampedHosts = new Map(
        (state.unifiedTabsByWorktree[worktreeId] ?? [])
          .filter((tab) => tab.contentType === 'terminal')
          .map((tab) => [tab.entityId, tab.executionHostId])
      )
      const hostPaneKeys = [...paneKeys].filter((paneKey) => {
        const entry = state.agentStatusByPaneKey.get(paneKey)
        const tabId = paneKeyTabId(paneKey)
        const tab = tabId ? tabsById.get(tabId) : undefined
        return isExecutionHostForWorktree(
          state,
          worktreeId,
          executionHostId,
          getAgentPaneExecutionHost(
            state,
            paneKey,
            entry,
            tab?.ptyId,
            tabId ? stampedHosts.get(tabId) : undefined
          )
        )
      })
      if (hostPaneKeys.length > 0) {
        get().acknowledgeAgents(hostPaneKeys, undefined, 'explicit')
      }
    }
  }
}
