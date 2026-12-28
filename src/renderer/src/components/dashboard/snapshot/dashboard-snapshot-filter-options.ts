import type { Translate } from '@/i18n/use-translate'
import {
  DASHBOARD_MAX_FILTER_OPTIONS,
  type DashboardFilterOptions
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { DEFAULT_WORKSPACE_STATUSES } from '../../../../../shared/workspace/status/workspace-status-defaults'
import type { DashboardSnapshotInput } from './build-dashboard-snapshot'
import { boundedLabel } from './dashboard-card-labels'
import { dashboardBotMetadata } from './dashboard-snapshot-bot'
import type {
  ActiveDashboardWorkspace,
  buildDashboardHostLabelLookup
} from '@/store/slices/agent-status/projection/dashboard-snapshot-workspaces'
import { translateWorkspaceBoardStatusLabel } from '@/components/sidebar/workspace-status/presentation/workspace-board-status-label'

export function buildDashboardSnapshotFilterOptions(
  state: Pick<DashboardSnapshotInput, 'workspaceStatuses' | 'botCatalog'>,
  activeWorkspaces: ActiveDashboardWorkspace[],
  botHostLabels: ReturnType<typeof buildDashboardHostLabelLookup> | null,
  t?: Translate
): DashboardFilterOptions {
  const projects = [
    ...new Map(activeWorkspaces.map((workspace) => [workspace.projectId, workspace])).values()
  ].map((workspace) => ({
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
  const bots = botHostLabels
    ? state.botCatalog
        ?.slice(0, DASHBOARD_MAX_FILTER_OPTIONS)
        .map((bot) => dashboardBotMetadata(bot, botHostLabels, t))
    : undefined
  return { projects, workspaceStatuses, ...(bots ? { bots } : {}) }
}
