import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { SshConnectionState } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { UISlice } from '../../../store/slices/ui/ui-slice-contract'
import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition,
  Worktree
} from '../../../../../shared/worktree/types'
import type { ExecutionHostRegistryEntry } from '../../../../../shared/execution-host/execution-host-registry-entry'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import type { ComposerStoreActions } from './composer-store-actions'
import type { SparsePreset } from '../../../../../shared/worktree/create-types'
import type { Project, ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { WorkspaceHostScope } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { WorkspaceSource as WorkspaceCreateTelemetrySource } from '../../../../../shared/workspace/creation/workspace-source'
import type { WorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'

/** 'parent-branch' yields to the project default on the same branch; 'chosen' is kept as is. */
export type BaseBranchStartPoint = 'parent-branch' | 'chosen'

export type ComposerTargetStoreModel = {
  initialRepoId: string | undefined
  initialEphemeralVmRecipeId: string | undefined
  initialName: string
  initialNote: string
  initialPrompt: string
  initialLinkedWorkItem: LinkedWorkItemSummary | null
  initialGitHubWorkItem: GitHubWorkItem | null
  initialGitLabWorkItem: GitLabWorkItem | null
  initialTaskSourceContext: TaskSourceContext | null
  initialWorkspaceTarget: WorkspaceCreationTargetHint | null
  initialWorkspaceStatus: WorkspaceStatus | undefined
  initialBaseBranch: string | undefined
  initialBaseBranchStartPoint?: BaseBranchStartPoint
  initialParentWorktreeId?: string
  persistDraft: boolean
  onCreated: (() => void) | undefined
  isSubmissionCancelled: () => boolean
  repoIdOverride: string | undefined
  onRepoIdOverrideChange: ((value: string) => void) | undefined
  telemetrySource: WorkspaceCreateTelemetrySource | undefined
  enableIssueAutomation: boolean
  initialProjectGroupId: string | undefined
  actions: ComposerStoreActions
  setNewWorkspaceDraft: ComposerStoreActions['setNewWorkspaceDraft']
  clearNewWorkspaceDraft: ComposerStoreActions['clearNewWorkspaceDraft']
  updateRepo: ComposerStoreActions['updateRepo']
  createFolderWorkspace: ComposerStoreActions['createFolderWorkspace']
  closeModal: ComposerStoreActions['closeModal']
  openSettingsPage: ComposerStoreActions['openSettingsPage']
  openSettingsTarget: ComposerStoreActions['openSettingsTarget']
  setActiveRuntimeEnvironmentPreference: ComposerStoreActions['setActiveRuntimeEnvironmentPreference']
  prefetchWorktreeCreateBase: ComposerStoreActions['prefetchWorktreeCreateBase']
  prefetchWorkItems: ComposerStoreActions['prefetchWorkItems']
  fetchSparsePresets: ComposerStoreActions['fetchSparsePresets']
  repos: readonly Repo[]
  projects: readonly Project[]
  projectGroups: readonly ProjectGroup[]
  projectHostSetups: readonly ProjectHostSetup[]
  activeRepoId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
  defaultWorktreeHostId: ExecutionHostId | null
  settings: GlobalSettings | null
  newWorkspaceDraft: UISlice['newWorkspaceDraft']
  worktreesByRepo: Record<string, Worktree[]>
  sparsePresetsByRepo: Record<string, SparsePreset[]>
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  sshConnectionStates: Map<string, SshConnectionState>
  sshTargetLabels: Map<string, string>
  sshConnectedGeneration: number
  runtimeEnvironments: readonly PublicKnownRuntimeEnvironment[]
  runtimeStatusByEnvironmentId: ReadonlyMap<string, RuntimeEnvironmentStatus>
  workspaceHostScope: WorkspaceHostScope
  eligibleRepos: Repo[]
  hostOptions: ExecutionHostRegistryEntry[]
  actionableHostIds: Set<ExecutionHostId>
  seedActiveRepoId: string | null
}
