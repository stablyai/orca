import type { StructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import type { AppState } from '@/store/types'
import type { Bot } from '#shared/bot-types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import {
  DASHBOARD_MAX_MAP_WORKSPACES,
  type DashboardSnapshot,
  type DashboardWorkspace
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import type { DashboardCardTerminalInputState } from './dashboard-card-terminal-input'
import { readDashboardClientHost } from './dashboard-client-host'
import type { DashboardCardContext, DashboardCardContextState } from './dashboard-card-context'
import {
  buildDashboardHostLabelLookup,
  collectActiveDashboardWorkspaces,
  dashboardCardMapWorkspaceMetadata,
  type ActiveDashboardWorkspace
} from '@/store/slices/agent-status/projection/dashboard-snapshot-workspaces'
import { boundedLabel } from './dashboard-card-labels'
import type { DashboardBotLineage } from './dashboard-bot-lineage'
import { buildDashboardSnapshotFilterOptions } from './dashboard-snapshot-filter-options'
import type { Translate } from '@/i18n/use-translate'
import {
  applyRebuiltWorkspaces,
  dashboardSnapshotReuseInputs,
  dirtyDashboardWorktrees,
  layOutDashboardCards,
  rememberFullDashboardBuild,
  reusableChangedKeys,
  type DashboardSnapshotReuse
} from './dashboard-snapshot-reuse'
import { buildDashboardWorkspace, type DashboardWorkspaceInputs } from './dashboard-workspace-build'

/** Keep builder inputs as a Pick so tests need only construct the store slices read here. */
export type DashboardSnapshotState = Pick<
  AppState,
  | 'repos'
  | 'worktreesByRepo'
  | 'tabsByWorktree'
  | 'agentStatusByPaneKey'
  | 'migrationUnsupportedByPtyId'
  | 'terminalLayoutsByTabId'
  | 'ptyIdsByTabId'
  | 'runtimePaneTitlesByTabId'
  | 'acknowledgedAgentsByPaneKey'
  | 'settings'
> &
  Pick<AppState, 'runtimeAgentOrchestrationByPaneKey' | 'remoteAgentOrchestrationByHost'> &
  DashboardCardContextState &
  Partial<
    DashboardCardTerminalInputState &
      Pick<
        AppState,
        | 'runtimeEnvironments'
        | 'sshTargetLabels'
        | 'unifiedTabsByWorktree'
        | 'workspaceLineageByChildKey'
        | 'activeWorktreeId'
        | 'activeWorkspaceExecutionHostId'
      >
  >

export type DashboardSnapshotInput = DashboardSnapshotState & {
  chatNames: StructuredChatTabNames
  botCatalog?: readonly Bot[]
  botFolderAncestors?: ReadonlyMap<string, readonly FolderWorkspace[]>
  botLineage?: DashboardBotLineage
}

function dashboardMapWorkspace(
  workspace: ActiveDashboardWorkspace,
  context: DashboardCardContext | undefined,
  clientPlatform: NodeJS.Platform
): DashboardWorkspace {
  const { worktree } = workspace
  return {
    repoId: workspace.projectId,
    worktreeId: worktree.id,
    repoName: boundedLabel(workspace.projectName),
    worktreeName: boundedLabel(worktree.displayName),
    ...(worktree.parentWorktreeId ? { parentWorktreeId: worktree.parentWorktreeId } : {}),
    ...dashboardCardMapWorkspaceMetadata(workspace, null, undefined, clientPlatform),
    workspaceStatusId: context?.workspaceStatus.id,
    workspaceStatusLabel: context?.workspaceStatus.label,
    workspaceStatusColor: context?.workspaceStatus.color,
    hasReview: context?.hasReview,
    review: context?.review
  }
}

type DashboardSnapshotContent = Pick<
  DashboardSnapshot,
  'cards' | 'repoIconsByRepoId' | 'filterOptions' | 'workspaces'
>

function buildAllWorkspaces(
  inputs: DashboardWorkspaceInputs,
  includeFilterOptions: boolean,
  reuse: DashboardSnapshotReuse | undefined
): DashboardSnapshotContent {
  const { state, includeCardDetails, clientHost } = inputs
  reuse?.shownTabTitles.clear()
  const activeWorktrees = collectActiveDashboardWorkspaces(state, includeCardDetails)
  const workspacesById = inputs.botHostLabels
    ? Map.groupBy(activeWorktrees, (workspace) => workspace.worktree.id)
    : undefined
  const filterOptions = includeFilterOptions
    ? buildDashboardSnapshotFilterOptions(state, activeWorktrees, inputs.botHostLabels, inputs.t)
    : undefined
  const built = new Map(
    activeWorktrees.map((workspace) => [
      workspace,
      buildDashboardWorkspace(workspace, inputs, workspacesById?.get(workspace.worktree.id))
    ])
  )
  const layout = layOutDashboardCards(built)
  if (reuse) {
    rememberFullDashboardBuild(reuse, activeWorktrees, built)
    reuse.filterOptions = filterOptions
  }
  const workspaces = includeCardDetails
    ? [...built]
        .slice(0, DASHBOARD_MAX_MAP_WORKSPACES)
        .map(([workspace, { context }]) =>
          dashboardMapWorkspace(workspace, context, clientHost.platform)
        )
    : undefined
  return { ...layout, filterOptions, ...(workspaces ? { workspaces } : {}) }
}

function rebuildChangedWorkspaces(
  inputs: DashboardWorkspaceInputs,
  changedKeys: ReadonlySet<string>,
  reuse: DashboardSnapshotReuse,
  snapshot: DashboardSnapshot
): DashboardSnapshotContent {
  const { projection } = inputs.state.agentStatusByPaneKey
  const built = new Map(
    [...dirtyDashboardWorktrees(reuse, projection, changedKeys)]
      .flatMap((worktreeId) => reuse.workspacesById.get(worktreeId) ?? [])
      .map((workspace) => [
        workspace,
        buildDashboardWorkspace(
          workspace,
          inputs,
          reuse.workspacesById.get(workspace.worktree.id),
          reuse.workspaces.get(workspace),
          changedKeys
        )
      ])
  )
  return {
    ...applyRebuiltWorkspaces(reuse, snapshot, built),
    filterOptions: reuse.filterOptions,
    ...(snapshot.workspaces ? { workspaces: snapshot.workspaces } : {})
  }
}

/** Reuse sidebar row/index derivation for serializable cards; fold terminal-less subagents into their spawning card. */
export function buildDashboardSnapshot(
  state: DashboardSnapshotInput,
  now: number,
  options: {
    includeCardDetails?: boolean
    includeFilterOptions?: boolean
    reuse?: DashboardSnapshotReuse
  } = {},
  t?: Translate
): DashboardSnapshot {
  const { reuse } = options
  const { projection } = state.agentStatusByPaneKey
  const clientHost = readDashboardClientHost()
  const reuseInputs = [
    ...dashboardSnapshotReuseInputs(state),
    options.includeCardDetails,
    options.includeFilterOptions,
    t,
    clientHost.platform,
    clientHost.userAgent,
    clientHost.osRelease
  ]
  const inputs: DashboardWorkspaceInputs = {
    state,
    includeCardDetails: options.includeCardDetails !== false,
    clientHost,
    shownTabTitles: reuse?.shownTabTitles,
    botHostLabels:
      options.includeCardDetails !== false && state.botCatalog?.length
        ? buildDashboardHostLabelLookup(state)
        : null,
    t
  }
  const changedKeys = reuse ? reusableChangedKeys(reuse, reuseInputs, projection) : null
  const content =
    reuse?.snapshot && changedKeys
      ? rebuildChangedWorkspaces(inputs, changedKeys, reuse, reuse.snapshot)
      : buildAllWorkspaces(inputs, options.includeFilterOptions !== false, reuse)
  const snapshot: DashboardSnapshot = {
    generatedAt: now,
    ...content,
    showIdle: state.settings?.experimentalAgentDashboardShowIdle === true
  }
  if (reuse) {
    reuse.inputs = reuseInputs
    reuse.projection = projection
    reuse.cursor = projection.changeCursor()
    reuse.snapshot = snapshot
  }
  return snapshot
}
