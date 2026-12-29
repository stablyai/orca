import type { UISlice } from './ui-slice-contract'
import {
  DEFAULT_ACTIVITY_INBOX_GROUP_BY,
  DEFAULT_ACTIVITY_INBOX_STATUS_FILTER,
  DEFAULT_ACTIVITY_SOURCE_LEVEL,
  DEFAULT_ACTIVITY_INBOX_VIEW,
  DEFAULT_AGENTS_GROUP_BY,
  DEFAULT_AGENTS_READ_FILTER
} from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import { normalizeVisibleExecutionHostIds } from '../../../../../shared/execution-host/execution-host'
import { normalizeActivityHiddenSources } from '#shared/agent-status/presentation/activity-hidden-sources'
import { toggleCollapsedGroupSet } from './collapsed-group-toggle'
import type { AppStoreSet } from '../../types'

/** Agents-view preferences; each setter persists immediately and stays separate from workspace-nav state. */
export function createAgentsViewPreferenceActions(set: AppStoreSet): Partial<UISlice> {
  return {
    agentsVisibleHostIds: null,
    setAgentsVisibleHostIds: (ids) => {
      const agentsVisibleHostIds = normalizeVisibleExecutionHostIds(ids)
      set({ agentsVisibleHostIds })
      window.api.ui.set({ agentsVisibleHostIds }).catch(console.error)
    },
    agentsFilterRepoIds: [],
    setAgentsFilterRepoIds: (ids) => {
      set({ agentsFilterRepoIds: ids })
      window.api.ui.set({ agentsFilterRepoIds: [...ids] }).catch(console.error)
    },
    agentsHideWorkspacesFromOtherDevices: false,
    setAgentsHideWorkspacesFromOtherDevices: (v) => {
      set({ agentsHideWorkspacesFromOtherDevices: v })
      window.api.ui.set({ agentsHideWorkspacesFromOtherDevices: v }).catch(console.error)
    },
    agentsHideAutomationGeneratedWorkspaces: false,
    setAgentsHideAutomationGeneratedWorkspaces: (v) => {
      set({ agentsHideAutomationGeneratedWorkspaces: v })
      window.api.ui.set({ agentsHideAutomationGeneratedWorkspaces: v }).catch(console.error)
    },
    agentsHideCliCreatedWorkspaces: false,
    setAgentsHideCliCreatedWorkspaces: (v) => {
      set({ agentsHideCliCreatedWorkspaces: v })
      window.api.ui.set({ agentsHideCliCreatedWorkspaces: v }).catch(console.error)
    },
    agentsShowChildAgents: false,
    setAgentsShowChildAgents: (v) => {
      set({ agentsShowChildAgents: v })
      window.api.ui.set({ agentsShowChildAgents: v }).catch(console.error)
    },
    agentsCompactMode: true,
    setAgentsCompactMode: (v) => {
      set({ agentsCompactMode: v })
      window.api.ui.set({ agentsCompactMode: v }).catch(console.error)
    },
    agentsShowSearch: true,
    setAgentsShowSearch: (v) => {
      set({ agentsShowSearch: v })
      window.api.ui.set({ agentsShowSearch: v }).catch(console.error)
    },
    agentsReadFilter: DEFAULT_AGENTS_READ_FILTER,
    agentsReadFilterStartupState: 'pending',
    setAgentsReadFilter: (v) => {
      set((s) => ({
        agentsReadFilter: v,
        ...(s.agentsReadFilterStartupState === 'pending'
          ? { agentsReadFilterStartupState: 'overridden' as const }
          : {})
      }))
      window.api.ui.set({ agentsReadFilter: v }).catch(console.error)
    },
    agentsGroupBy: DEFAULT_AGENTS_GROUP_BY,
    setAgentsGroupBy: (v) => {
      set({ agentsGroupBy: v })
      window.api.ui.set({ agentsGroupBy: v }).catch(console.error)
    },
    // Why: keys outlive empty groups so a folded group stays folded when it refills.
    agentsCollapsedGroups: new Set<string>(),
    toggleAgentsCollapsedGroup: (key) =>
      set((s) => {
        const next = toggleCollapsedGroupSet(s.agentsCollapsedGroups, key)
        window.api.ui.set({ agentsCollapsedGroups: [...next] }).catch(console.error)
        return { agentsCollapsedGroups: next }
      }),
    activityInboxStatusFilter: DEFAULT_ACTIVITY_INBOX_STATUS_FILTER,
    setActivityInboxStatusFilter: (v) => {
      set({ activityInboxStatusFilter: v })
      window.api.ui.set({ activityInboxStatusFilter: v }).catch(console.error)
    },
    activityInboxHiddenSources: [],
    setActivityInboxHiddenSources: (keys) => {
      const activityInboxHiddenSources = normalizeActivityHiddenSources(keys)
      set({ activityInboxHiddenSources })
      window.api.ui.set({ activityInboxHiddenSources }).catch(console.error)
    },
    activityInboxSourceLevel: DEFAULT_ACTIVITY_SOURCE_LEVEL,
    setActivityInboxSourceLevel: (activityInboxSourceLevel) => {
      set({ activityInboxSourceLevel })
      window.api.ui.set({ activityInboxSourceLevel }).catch(console.error)
    },
    activityInboxGroupBy: DEFAULT_ACTIVITY_INBOX_GROUP_BY,
    setActivityInboxGroupBy: (v) => {
      set({ activityInboxGroupBy: v })
      window.api.ui.set({ activityInboxGroupBy: v }).catch(console.error)
    },
    activityInboxView: DEFAULT_ACTIVITY_INBOX_VIEW,
    setActivityInboxView: (v) => {
      set({ activityInboxView: v })
      window.api.ui.set({ activityInboxView: v }).catch(console.error)
    }
  }
}
