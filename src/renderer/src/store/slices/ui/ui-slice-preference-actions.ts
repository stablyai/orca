import {
  DEFAULT_STATUS_BAR_USAGE_FORMAT,
  normalizeStatusBarUsageFormat
} from '../../../../../shared/status-bar/status-bar-usage-format'
import type { UISlice } from './ui-slice-contract'
import { normalizeUsageMachine } from '../../../../../shared/agent-usage/display/usage-machine'
import { workspaceHostScopeForVisibleHosts } from '../../../../../shared/workspace-view/workspace-host-visibility'
import { createAgentsViewPreferenceActions } from './ui-slice-agents-view-preference-actions'
import {
  DEFAULT_AGENT_ACTIVITY_DISPLAY_MODE,
  normalizeAgentActivityDisplayMode
} from '../../../../../shared/agent-status/presentation/agent-activity-display-mode'
import { DEFAULT_SHOW_SLEEPING_WORKSPACES } from '../../../../../shared/workspace-view/sleeping-workspace-visibility'
import { DEFAULT_STATUS_BAR_ITEMS } from '../../../../../shared/status-bar/status-bar-defaults'
import {
  DEFAULT_WORKTREE_CARD_PROPERTIES,
  getWorktreeCardModeUpdates,
  normalizeWorktreeCardProperties
} from '../../../../../shared/worktree/row-display/card-properties'
import {
  DEFAULT_USAGE_PERCENTAGE_DISPLAY,
  normalizeUsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import {
  DEFAULT_STATUS_BAR_USAGE_MODE,
  normalizeStatusBarUsageMode
} from '../../../../../shared/status-bar/status-bar-usage-mode'
import {
  normalizeExecutionHostOrder,
  normalizeExecutionHostScope,
  normalizeVisibleExecutionHostIds
} from '../../../../../shared/execution-host/execution-host'
import {
  ALL_AUTOMATION_HOSTS_FILTER,
  toPersistedAutomationHostFilter
} from '../../../../../shared/automations/ownership/automation-host-filter'
import {
  clampWorkspaceBoardColumnWidth,
  clampWorkspaceBoardOpacity,
  cloneDefaultWorkspaceStatuses,
  normalizeWorkspaceStatuses,
  WORKSPACE_BOARD_COLUMN_WIDTH_DEFAULT
} from '../../../../../shared/workspace/status/workspace-statuses'
import { createHostWorkspaceStatusActions } from './ui-slice-host-workspace-statuses'
import { createUiBotPreferenceActions } from './ui-slice-bot-preference-actions'
import { createGroupPreferenceActions } from './collapsed-group-toggle'
import { createLazyActionGroup } from '../worktrees/lazy-core-slice-actions'
import type { AppStoreGet, AppStoreSet } from '../../types'
import { workspaceStatusHostKey } from '@/web/runtime/client/web-active-environment-ref'

function createWorkspaceStatusActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  UISlice,
  | 'workspaceStatuses'
  | 'committedWorkspaceStatuses'
  | 'pendingWorkspaceStatusHost'
  | 'setWorkspaceStatuses'
  | 'refreshWorkspaceStatuses'
> {
  const initialStatuses = cloneDefaultWorkspaceStatuses()
  const pendingStatuses: UISlice['workspaceStatuses'][] = []

  function reconcilePendingStatuses(): void {
    // Hydration can replace the catalog while the previous host's replies are in flight.
    if (pendingStatuses.length && get().pendingWorkspaceStatusHost !== workspaceStatusHostKey()) {
      pendingStatuses.length = 0
    }
  }

  function settleStatuses(edit: UISlice['workspaceStatuses'], saved: boolean): boolean {
    reconcilePendingStatuses()
    const index = pendingStatuses.indexOf(edit)
    if (index === -1) {
      return false
    }
    const state = get()
    // A saved replacement supersedes every earlier edit, even if its reply arrives first.
    if (saved) {
      pendingStatuses.splice(0, index + 1)
    } else {
      pendingStatuses.splice(index, 1)
    }
    const acknowledged = saved && window.api.ui.acknowledgedWorkspaceStatuses?.()
    const committedWorkspaceStatuses = acknowledged
      ? normalizeWorkspaceStatuses(acknowledged)
      : saved
        ? edit
        : state.committedWorkspaceStatuses
    const workspaceStatuses = pendingStatuses.at(-1) ?? committedWorkspaceStatuses
    set({
      committedWorkspaceStatuses,
      workspaceStatuses,
      pendingWorkspaceStatusHost: pendingStatuses.length ? state.pendingWorkspaceStatusHost : null
    })
    return saved
  }

  return {
    workspaceStatuses: initialStatuses,
    committedWorkspaceStatuses: initialStatuses,
    pendingWorkspaceStatusHost: null,
    refreshWorkspaceStatuses: async () => {
      const host = workspaceStatusHostKey()
      const before = get().committedWorkspaceStatuses
      try {
        const statuses = window.api.ui.readHostWorkspaceStatuses
          ? await window.api.ui.readHostWorkspaceStatuses()
          : (await window.api.ui.get()).workspaceStatuses
        if (
          !statuses?.length ||
          host !== workspaceStatusHostKey() ||
          get().pendingWorkspaceStatusHost ||
          before !== get().committedWorkspaceStatuses
        ) {
          return false
        }
        const workspaceStatuses = normalizeWorkspaceStatuses(statuses)
        set({ workspaceStatuses, committedWorkspaceStatuses: workspaceStatuses })
        return true
      } catch {
        return false
      }
    },
    setWorkspaceStatuses: async (statuses) => {
      const normalized = normalizeWorkspaceStatuses(statuses)
      reconcilePendingStatuses()
      pendingStatuses.push(normalized)
      set({ workspaceStatuses: normalized, pendingWorkspaceStatusHost: workspaceStatusHostKey() })
      const persist = window.api.ui.setWithAck ?? window.api.ui.set
      try {
        await persist({ workspaceStatuses: normalized })
      } catch (error) {
        settleStatuses(normalized, false)
        console.error(error)
        return false
      }
      return settleStatuses(normalized, true)
    }
  }
}

/** Builds preference defaults and setters for the UI slice, leaving durable writes to the persistence layer. */
export function createUiPreferenceActions(set: AppStoreSet, get: AppStoreGet): Partial<UISlice> {
  // Toggles made while the remote sync code loads keep click order, so the last one wins.
  const syncRemoteAntigravityToggle = createLazyActionGroup(
    () => import('./remote-antigravity-usage-toggle-sync'),
    'remote-antigravity-usage-toggle-sync'
  )(
    (sync) => sync.scheduleRemoteAntigravityUsageToggleSync,
    (error) => console.error('Failed to sync the Antigravity usage toggle:', error)
  )
  return {
    gitGraphFiltersByWorktree: {},
    sidebarBody: 'workspaces',
    setSidebarBody: (body) => set({ sidebarBody: body }),

    ...createGroupPreferenceActions(set, get),

    sortBy: 'recent',
    setSortBy: (s) => set({ sortBy: s }),

    // Why: bare set — persists only via the debounced window.api.ui.set writer in App.tsx, not on its own.
    projectOrderBy: 'manual',
    setProjectOrderBy: (p) => set({ projectOrderBy: p }),

    showActiveOnly: false,
    setShowActiveOnly: (v) => set({ showActiveOnly: v }),

    showSleepingWorkspaces: DEFAULT_SHOW_SLEEPING_WORKSPACES,
    setShowSleepingWorkspaces: (v) => set({ showSleepingWorkspaces: v }),

    workspaceHostScope: 'all',
    // Why: host scope is presentation/filtering only — must never trigger resource teardown (terminals, browser pages).
    setWorkspaceHostScope: (scope) => {
      const normalized = normalizeExecutionHostScope(scope)
      const visibleWorkspaceHostIds = normalized === 'all' ? null : [normalized]
      set({ workspaceHostScope: normalized, visibleWorkspaceHostIds })
    },
    visibleWorkspaceHostIds: null,
    setVisibleWorkspaceHostIds: (ids) => {
      const normalized = normalizeVisibleExecutionHostIds(ids)
      set({
        visibleWorkspaceHostIds: normalized,
        workspaceHostScope: workspaceHostScopeForVisibleHosts(normalized, get().workspaceHostScope)
      })
    },
    workspaceHostOrder: [],
    setWorkspaceHostOrder: (ids) => {
      const workspaceHostOrder = normalizeExecutionHostOrder(ids)
      set({ workspaceHostOrder })
      window.api.ui.set({ workspaceHostOrder }).catch(console.error)
    },
    automationHostFilter: ALL_AUTOMATION_HOSTS_FILTER,
    setAutomationHostFilter: (filter) => {
      window.api.ui
        .set({ automationHostFilter: toPersistedAutomationHostFilter(filter) })
        .catch(console.error)
      set({ automationHostFilter: filter })
    },
    manualRepoOrder: [],

    hideDefaultBranchWorkspace: false,
    setHideDefaultBranchWorkspace: (v) => set({ hideDefaultBranchWorkspace: v }),
    hideAutomationGeneratedWorkspaces: false,
    setHideAutomationGeneratedWorkspaces: (v) => set({ hideAutomationGeneratedWorkspaces: v }),
    hideCliCreatedWorkspaces: false,
    setHideCliCreatedWorkspaces: (v) => set({ hideCliCreatedWorkspaces: v }),
    hideDetachedHeadWorkspaces: false,
    setHideDetachedHeadWorkspaces: (v) => set({ hideDetachedHeadWorkspaces: v }),
    hideWorkspacesFromOtherDevices: false,
    setHideWorkspacesFromOtherDevices: (v) => set({ hideWorkspacesFromOtherDevices: v }),
    hidePoppedOutWorkspaces: false,
    setHidePoppedOutWorkspaces: (v) => set({ hidePoppedOutWorkspaces: v }),
    alwaysShowDefaultBranchWorkspace: true,
    setAlwaysShowDefaultBranchWorkspace: (v) => set({ alwaysShowDefaultBranchWorkspace: v }),
    ...createUiBotPreferenceActions(set, get),

    explorerDisplayRootByWorktree: {},
    /** Stores an explicit root choice while rejecting empty IDs and prototype-related record keys. */
    setExplorerDisplayRootForWorktree: (worktreeId, value) => {
      if (!worktreeId || ['__proto__', 'constructor', 'prototype'].includes(worktreeId)) {
        return
      }
      set((s) => ({
        explorerDisplayRootByWorktree: {
          ...s.explorerDisplayRootByWorktree,
          [worktreeId]: value
        }
      }))
    },
    showDotfilesByWorktree: {},
    setShowDotfilesForWorktree: (worktreeId, showDotfiles) =>
      set((s) => {
        if (!worktreeId) {
          return s
        }
        const current = s.showDotfilesByWorktree[worktreeId] ?? true
        if (current === showDotfiles) {
          return s
        }
        const next = { ...s.showDotfilesByWorktree }
        // Why: showing dotfiles is the default; only persist worktree-level opt-outs.
        if (showDotfiles) {
          delete next[worktreeId]
        } else {
          next[worktreeId] = false
        }
        return { showDotfilesByWorktree: next }
      }),
    toggleShowDotfilesForWorktree: (worktreeId) =>
      set((s) => {
        if (!worktreeId) {
          return s
        }
        const nextShowDotfiles = !(s.showDotfilesByWorktree[worktreeId] ?? true)
        const next = { ...s.showDotfilesByWorktree }
        if (nextShowDotfiles) {
          delete next[worktreeId]
        } else {
          next[worktreeId] = false
        }
        return { showDotfilesByWorktree: next }
      }),

    notificationsMutedByWorktree: {},
    toggleWorktreeNotificationsMuted: (worktreeId) =>
      set((s) => {
        if (!worktreeId) {
          return s
        }
        const nextMuted = s.notificationsMutedByWorktree[worktreeId] !== true
        const next = { ...s.notificationsMutedByWorktree }
        // Why: not muted is the default; only persist worktree-level opt-ins.
        if (nextMuted) {
          next[worktreeId] = true
        } else {
          delete next[worktreeId]
        }
        return { notificationsMutedByWorktree: next }
      }),

    filterRepoIds: [],
    setFilterRepoIds: (ids) => set({ filterRepoIds: ids }),

    ...createAgentsViewPreferenceActions(set),

    worktreeCardProperties: [...DEFAULT_WORKTREE_CARD_PROPERTIES],
    _worktreeCardModeDefaulted: true,
    setWorktreeCardMode: (mode) => {
      const updates = getWorktreeCardModeUpdates(mode)
      set((s) => ({
        settings: s.settings ? { ...s.settings, ...updates.settings } : s.settings,
        worktreeCardProperties: updates.ui.worktreeCardProperties,
        _worktreeCardModeDefaulted: true
      }))
      void Promise.all([
        window.api.settings.set(updates.settings).then((nextSettings) => {
          if (nextSettings) {
            set({ settings: nextSettings })
          }
        }),
        window.api.ui.set(updates.ui)
      ]).catch(console.error)
    },
    setWorktreeCardProperties: (properties) => {
      const normalized = normalizeWorktreeCardProperties(properties)
      set({ worktreeCardProperties: normalized, _worktreeCardModeDefaulted: false })
      window.api.ui
        .set({ worktreeCardProperties: normalized, _worktreeCardModeDefaulted: false })
        .catch(console.error)
    },
    showAgentModels: false,
    setShowAgentModels: (show) => {
      set({ showAgentModels: show })
      window.api.ui.set({ showAgentModels: show }).catch(console.error)
    },
    agentActivityDisplayMode: DEFAULT_AGENT_ACTIVITY_DISPLAY_MODE,
    setAgentActivityDisplayMode: (mode) => {
      const normalized = normalizeAgentActivityDisplayMode(mode)
      window.api.ui.set({ agentActivityDisplayMode: normalized }).catch(console.error)
      set({ agentActivityDisplayMode: normalized })
    },

    ...createWorkspaceStatusActions(set, get),
    ...createHostWorkspaceStatusActions(set, get),

    workspaceBoardOpacity: 1,
    setWorkspaceBoardOpacity: (opacity) => {
      const clamped = clampWorkspaceBoardOpacity(opacity)
      window.api.ui.set({ workspaceBoardOpacity: clamped }).catch(console.error)
      set({ workspaceBoardOpacity: clamped })
    },

    workspaceBoardColumnWidth: WORKSPACE_BOARD_COLUMN_WIDTH_DEFAULT,
    setWorkspaceBoardColumnWidth: (width) => {
      const clamped = clampWorkspaceBoardColumnWidth(width)
      window.api.ui.set({ workspaceBoardColumnWidth: clamped }).catch(console.error)
      set({ workspaceBoardColumnWidth: clamped })
    },

    syncTaskStatusFromWorkspaceBoard: false,
    setSyncTaskStatusFromWorkspaceBoard: (enabled) => {
      window.api.ui.set({ syncTaskStatusFromWorkspaceBoard: enabled }).catch(console.error)
      set({ syncTaskStatusFromWorkspaceBoard: enabled })
    },

    statusBarItems: [...DEFAULT_STATUS_BAR_ITEMS],
    toggleStatusBarItem: (item) => {
      const current = get().statusBarItems || DEFAULT_STATUS_BAR_ITEMS
      const enabled = !current.includes(item)
      const updated = enabled ? [...current, item] : current.filter((i) => i !== item)
      set({ statusBarItems: updated })
      const persisted = window.api.ui.set({ statusBarItems: updated }).catch(console.error)
      if (item === 'antigravity') {
        // Pass the state at click time, which names the focused host.
        void syncRemoteAntigravityToggle(get, persisted, enabled, get()).catch(console.error)
      }
    },

    agentDashboardDrawerOpen: false,
    setAgentDashboardDrawerOpen: (open) => set({ agentDashboardDrawerOpen: open }),
    agentDashboardDialogWorktreeId: null,
    setAgentDashboardDialogWorktreeId: (worktreeId) =>
      set({ agentDashboardDialogWorktreeId: worktreeId }),
    statusBarVisible: true,
    setStatusBarVisible: (v) => {
      window.api.ui.set({ statusBarVisible: v }).catch(console.error)
      set({ statusBarVisible: v })
    },
    usagePercentageDisplay: DEFAULT_USAGE_PERCENTAGE_DISPLAY,
    setUsagePercentageDisplay: (display) => {
      const normalized = normalizeUsagePercentageDisplay(display)
      // Why: changing the control is the discovery path, so permanently dismiss the one-time change notice.
      window.api.ui
        .set({
          usagePercentageDisplay: normalized,
          usagePercentageDisplayChangeNoticeDismissed: true
        })
        .catch(console.error)
      set({
        usagePercentageDisplay: normalized,
        usagePercentageDisplayChangeNoticeDismissed: true
      })
    },
    statusBarUsageFormat: { ...DEFAULT_STATUS_BAR_USAGE_FORMAT },
    setStatusBarUsageFormat: (format) => {
      const normalized = normalizeStatusBarUsageFormat(format)
      window.api.ui.set({ statusBarUsageFormat: normalized }).catch(console.error)
      set({ statusBarUsageFormat: normalized })
    },
    usageMachine: null,
    setUsageMachine: (machine) => {
      const usageMachine = normalizeUsageMachine(machine)
      window.api.ui.set({ usageMachine }).catch(console.error)
      set({ usageMachine })
    },
    statusBarUsageMode: DEFAULT_STATUS_BAR_USAGE_MODE,
    setStatusBarUsageMode: (mode) => {
      const normalized = normalizeStatusBarUsageMode(mode)
      // Why: choosing either mode discovers the selector; old hosts never arm the new notice.
      const updates = {
        statusBarUsageMode: normalized,
        ...(!get().statusBarCompactChangeNoticeDismissed
          ? { statusBarCompactChangeNoticeDismissed: true }
          : {})
      }
      window.api.ui.set(updates).catch(console.error)
      set(updates)
    }
  }
}
