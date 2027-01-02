import type { AppState } from '@/store/types'
import {
  DASHBOARD_MAX_MAP_WORKSPACES,
  type DashboardFilterOptions
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { DEFAULT_WORKSPACE_STATUSES } from '../../../../../shared/workspace/status/workspace-status-defaults'
import { boundedLabel } from './dashboard-card-labels'
import type { ActiveDashboardWorkspace } from '@/store/slices/agent-status/projection/dashboard-snapshot-workspaces'
import { translateWorkspaceBoardStatusLabel } from '@/components/sidebar/workspace-status/presentation/workspace-board-status-label'

export function buildDashboardSnapshotFilterOptions(
  state: Partial<Pick<AppState, 'workspaceStatuses'>>,
  activeWorkspaces: ActiveDashboardWorkspace[]
): DashboardFilterOptions {
  // Main rejects the whole snapshot, cards included, when this list is over the limit.
  const projects = [
    ...new Map(activeWorkspaces.map((workspace) => [workspace.projectId, workspace])).values()
  ]
    .slice(0, DASHBOARD_MAX_MAP_WORKSPACES)
    .map((workspace) => ({
      id: workspace.projectId,
      label: boundedLabel(workspace.projectName)
    }))
  const workspaceStatuses = (
    state.workspaceStatuses && state.workspaceStatuses.length > 0
      ? state.workspaceStatuses
      : DEFAULT_WORKSPACE_STATUSES
  ).map((status) => ({
    id: status.id,
    label: translateWorkspaceBoardStatusLabel(status),
    color: status.color
  }))
  return { projects, workspaceStatuses }
}
