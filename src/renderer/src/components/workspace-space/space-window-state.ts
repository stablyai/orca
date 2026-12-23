import type { AppState } from '@/store/types'
import { sanitizeDesktopWorkspaceSpaceAnalysis } from '@/store/slices/workspace-cleanup/workspace-space-scope'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { WorktreeDeleteState } from '@/store/slices/worktrees/teardown/worktree-delete-state-types'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

export function pickSpaceWindowState(state: AppState) {
  return {
    workspaceSpaceAnalysis: state.workspaceSpaceAnalysis,
    workspaceSpaceScanError: state.workspaceSpaceScanError,
    workspaceSpaceScanProgress: state.workspaceSpaceScanProgress,
    workspaceSpaceScanning: state.workspaceSpaceScanning,
    workspaceSpaceMeasurements: state.workspaceSpaceMeasurements,
    repos: state.repos,
    worktreesByRepo: selectWorktreesByRepo(state),
    detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state),
    runtimeEnvironments: state.runtimeEnvironments,
    runtimeEnvironmentCatalogHydrated: state.runtimeEnvironmentCatalogHydrated,
    removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds,
    folderWorkspaces: selectFolderWorkspaces(state),
    projectGroups: state.projectGroups,
    restoredRuntimeHostIdByWorkspaceSessionKey: state.restoredRuntimeHostIdByWorkspaceSessionKey,
    settings: state.settings,
    tabsByWorktree: state.tabsByWorktree,
    ptyIdsByTabId: state.ptyIdsByTabId,
    agentStatusByPaneKey: state.agentStatusByPaneKey,
    migrationUnsupportedByPtyId: state.migrationUnsupportedByPtyId,
    runtimePaneTitlesByTabId: state.runtimePaneTitlesByTabId,
    agentStatusEpoch: state.agentStatusEpoch,
    openFiles: state.openFiles,
    editorDrafts: state.editorDrafts,
    browserTabsByWorktree: state.browserTabsByWorktree,
    gitStatusByWorktree: state.gitStatusByWorktree,
    gitStatusHostByWorktree: state.gitStatusHostByWorktree,
    gitStatusReadErrorByWorktree: state.gitStatusReadErrorByWorktree,
    hostedReviewCache: state.hostedReviewCache,
    issueCache: state.issueCache,
    linearIssueCache: state.linearIssueCache,
    activeWorktreeId: state.activeWorktreeId,
    activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId,
    deleteStateByWorktreeId: state.deleteStateByWorktreeId,
    worktreeLineageById: state.worktreeLineageById,
    sshConnectionStates: state.sshConnectionStates,
    sshTargetLabels: state.sshTargetLabels
  }
}

export type SpaceWindowState = ReturnType<typeof pickSpaceWindowState>
export type SpaceWindowStateUpdate = Omit<SpaceWindowState, 'editorDrafts'> &
  Partial<Pick<SpaceWindowState, 'editorDrafts'>>
/** What crosses IPC: agent statuses as rows, since their projection holds listeners IPC can't clone. */
export type SpaceWindowMessage = Omit<SpaceWindowStateUpdate, 'agentStatusByPaneKey'> & {
  agentStatusByPaneKey: [string, AgentStatusEntry][]
}

export function toSpaceWindowMessage(update: SpaceWindowStateUpdate): SpaceWindowMessage {
  return { ...update, agentStatusByPaneKey: Array.from(update.agentStatusByPaneKey.entries()) }
}

export function fromSpaceWindowMessage(message: SpaceWindowMessage): SpaceWindowStateUpdate {
  return { ...message, agentStatusByPaneKey: acceptedAgentStatuses(message.agentStatusByPaneKey) }
}

export function mergeSpaceWindowState(
  current: Pick<
    AppState,
    | 'workspaceSpaceAnalysis'
    | 'workspaceSpaceScanning'
    | 'workspaceSpaceScanProgress'
    | 'workspaceSpaceScanError'
    | 'workspaceSpaceMeasurements'
  >,
  incoming: SpaceWindowStateUpdate,
  localScanInFlight: boolean
): SpaceWindowStateUpdate {
  const currentAnalysis = current.workspaceSpaceAnalysis
    ? sanitizeDesktopWorkspaceSpaceAnalysis(current.workspaceSpaceAnalysis, incoming)
    : null
  const incomingAnalysis = incoming.workspaceSpaceAnalysis
    ? sanitizeDesktopWorkspaceSpaceAnalysis(incoming.workspaceSpaceAnalysis, incoming)
    : null
  return {
    ...incoming,
    workspaceSpaceAnalysis: selectSpaceWindowAnalysis(currentAnalysis, incomingAnalysis),
    // A busy flag copied from the main window does not make the scan local.
    ...(localScanInFlight && {
      workspaceSpaceScanning: current.workspaceSpaceScanning,
      workspaceSpaceScanProgress: current.workspaceSpaceScanProgress,
      workspaceSpaceScanError: current.workspaceSpaceScanError,
      workspaceSpaceMeasurements: current.workspaceSpaceMeasurements
    })
  }
}

export function mergeSpaceWindowDeleteStates(
  local: Readonly<Record<string, WorktreeDeleteState>>,
  incoming: Readonly<Record<string, WorktreeDeleteState>>,
  mainOwned: Readonly<Record<string, WorktreeDeleteState>>
): Record<string, WorktreeDeleteState> {
  const merged: Record<string, WorktreeDeleteState> = { ...incoming }
  for (const [key, state] of Object.entries(local)) {
    if (state.isDeleting && mainOwned[key] !== state) {
      merged[key] = state
    }
  }
  return merged
}

function selectSpaceWindowAnalysis(
  current: SpaceWindowState['workspaceSpaceAnalysis'],
  incoming: SpaceWindowState['workspaceSpaceAnalysis']
): SpaceWindowState['workspaceSpaceAnalysis'] {
  if (!current || !incoming) {
    return current ?? incoming
  }
  if (current.scannedAt !== incoming.scannedAt) {
    return current.scannedAt > incoming.scannedAt ? current : incoming
  }
  if (current.worktrees.length !== incoming.worktrees.length) {
    return current.worktrees.length < incoming.worktrees.length ? current : incoming
  }
  const detailCount = (analysis: typeof current): number =>
    analysis.worktrees.reduce((total, row) => total + row.topLevelItems.length, 0)
  return detailCount(incoming) > detailCount(current) ? incoming : current
}

export function isSpaceWindowMessage(value: unknown): value is SpaceWindowMessage {
  return (
    value !== null &&
    typeof value === 'object' &&
    'repos' in value &&
    Array.isArray(value.repos) &&
    'worktreesByRepo' in value &&
    typeof value.worktreesByRepo === 'object' &&
    'workspaceSpaceAnalysis' in value &&
    'settings' in value &&
    'agentStatusByPaneKey' in value &&
    Array.isArray(value.agentStatusByPaneKey)
  )
}

export function spaceWindowStateChanged(a: AppState, b: AppState): boolean {
  const before = Object.values(pickSpaceWindowState(a))
  const after = Object.values(pickSpaceWindowState(b))
  return before.some((value, index) => value !== after[index])
}
