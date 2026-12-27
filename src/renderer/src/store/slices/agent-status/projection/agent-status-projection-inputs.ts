import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { AppState } from '../../../types'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'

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
  | keyof WorktreeRuntimeOwnerState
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
    worktreesByRepo: selectWorktreesByRepo(state),
    detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state),
    folderWorkspaces: selectFolderWorkspaces(state),
    projectGroups: state.projectGroups,
    runtimeEnvironments: state.runtimeEnvironments,
    runtimeEnvironmentCatalogHydrated: state.runtimeEnvironmentCatalogHydrated,
    settings: state.settings,
    restoredRuntimeHostIdByWorkspaceSessionKey: state.restoredRuntimeHostIdByWorkspaceSessionKey,
    removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds,
    wslMovedProjects: state.wslMovedProjects,
    activeWorktreeId: state.activeWorktreeId,
    activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId
  }
}
