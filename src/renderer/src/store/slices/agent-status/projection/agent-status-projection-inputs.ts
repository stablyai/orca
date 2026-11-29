import type { AppState } from '../../../types'

/**
 * Exact subset of `AppState` fields read when diffing against the prior projection commit.
 * Retaining only these references prevents `AgentStatusProjectionState` from pinning replaced
 * unrelated store slices (or full historical `AppState` roots) in V8 heap.
 */
export type AgentStatusProjectionInputs = Pick<
  AppState,
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
  | 'runtimePaneTitlesByTabId'
  | 'ptyIdsByTabId'
  | 'terminalLayoutsByTabId'
  | 'paneForegroundAgentByPaneKey'
  | 'runtimeAgentOrchestrationByPaneKey'
  | 'migrationUnsupportedByPtyId'
  | 'agentSenderPublicationsByHost'
  | 'acknowledgedAgentsByPaneKey'
  | 'repos'
  | 'worktreesByRepo'
  | 'detectedWorktreesByRepo'
  | 'folderWorkspaces'
  | 'projectGroups'
  | 'runtimeEnvironments'
  | 'runtimeEnvironmentCatalogHydrated'
  | 'settings'
  | 'restoredRuntimeHostIdByWorkspaceSessionKey'
  | 'removedRuntimeEnvironmentIds'
  | 'activeWorktreeId'
  | 'activeWorkspaceExecutionHostId'
>

export function captureAgentStatusProjectionInputs(state: AppState): AgentStatusProjectionInputs {
  return {
    tabsByWorktree: state.tabsByWorktree,
    unifiedTabsByWorktree: state.unifiedTabsByWorktree,
    runtimePaneTitlesByTabId: state.runtimePaneTitlesByTabId,
    ptyIdsByTabId: state.ptyIdsByTabId,
    terminalLayoutsByTabId: state.terminalLayoutsByTabId,
    paneForegroundAgentByPaneKey: state.paneForegroundAgentByPaneKey,
    runtimeAgentOrchestrationByPaneKey: state.runtimeAgentOrchestrationByPaneKey,
    migrationUnsupportedByPtyId: state.migrationUnsupportedByPtyId,
    agentSenderPublicationsByHost: state.agentSenderPublicationsByHost,
    acknowledgedAgentsByPaneKey: state.acknowledgedAgentsByPaneKey,
    repos: state.repos,
    worktreesByRepo: state.worktreesByRepo,
    detectedWorktreesByRepo: state.detectedWorktreesByRepo,
    folderWorkspaces: state.folderWorkspaces,
    projectGroups: state.projectGroups,
    runtimeEnvironments: state.runtimeEnvironments,
    runtimeEnvironmentCatalogHydrated: state.runtimeEnvironmentCatalogHydrated,
    settings: state.settings,
    restoredRuntimeHostIdByWorkspaceSessionKey: state.restoredRuntimeHostIdByWorkspaceSessionKey,
    removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds,
    activeWorktreeId: state.activeWorktreeId,
    activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId
  }
}
