import type { GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { GitPushTarget } from '../../../../shared/worktree/types'
import type { JiraIssue } from '../../../../shared/jira/jira-types'
import type { ItsaplanIssue } from '../../../../shared/itsaplan/itsaplan-types'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import type { LinearIssue } from '../../../../shared/linear/issue-types'
import type { SparsePreset } from '../../../../shared/worktree/create-types'
import type { PendingSmartGitHubSubmitResolution } from './linked-work-items/source-selection-decisions'
import type {
  JiraIssueSelectOptions,
  SmartWorkspaceNameSelection
} from '@/components/new-workspace/name-field/smart-workspace-name-field-model'
export type ComposerSourceModel = {
  addComposerAttachments: (paths: string[]) => void
  applyLinkedGitLabWorkItem: (item: GitLabWorkItem) => void
  applyLinkedWorkItem: (
    item: GitHubWorkItem,
    options?: { preserveBranchNameOverride?: boolean | undefined }
  ) => void
  applyNativeDrop: (paths: string[], isCurrentOwner: () => boolean) => Promise<void>
  applyLocalComposerDrop: (paths: string[], canApply?: () => boolean) => Promise<void>
  canPrefetchSelectedRepoWorkItems: boolean
  folderCreateDisabled: boolean
  handleAddAttachment: () => Promise<void>
  handleBaseBranchChange: (next: string | undefined) => void
  handleBaseBranchMrSelect: (
    nextBaseBranch: string,
    item: GitLabWorkItem,
    nextPushTarget?: GitPushTarget | undefined,
    nextCompareBaseRef?: string | undefined,
    options?: { sourceAlreadyLinked?: boolean }
  ) => void
  handleBaseBranchPrSelect: (
    nextBaseBranch: string,
    item: GitHubWorkItem,
    nextPushTarget?: GitPushTarget | undefined,
    nextBranchNameOverride?: string | undefined,
    nextCompareBaseRef?: string | undefined,
    options?: { sourceAlreadyLinked?: boolean }
  ) => void
  handleBranchNameOverrideChange: (value: string | undefined) => void
  handleClearSmartNameSelection: () => void
  handleFolderSourceRepoChange: (value: string) => void
  handleLinkPopoverChange: (open: boolean) => void
  handleNameValueChange: (nextName: string) => void
  handleOpenAgentSettings: () => void
  /** Undefined for a source on a relayed WSL host: Settings here cannot connect its Jira. */
  handleOpenJiraSettings: (() => void) | undefined
  handleProjectChange: (projectId: string) => void
  handleProjectHostSetupChange: (setupId: string) => void
  handleRemoveLinkedWorkItem: () => void
  handleRepoChange: (
    value: string,
    options?: { preserveStartFrom?: boolean | undefined; forceResetStartFrom?: boolean | undefined }
  ) => void
  handleReuseSelectedBranchChange: (next: boolean) => void
  handleSelectLinkedItem: (item: GitHubWorkItem) => void
  handleSmartBranchSelect: (refName: string, localBranchName: string) => void
  handleSmartGitHubItemSelect: (item: GitHubWorkItem) => void
  handleSmartGitLabItemSelect: (item: GitLabWorkItem) => void
  handleSmartJiraIssueSelect: (
    issue: JiraIssue,
    sourceContext: TaskSourceContext,
    options?: JiraIssueSelectOptions
  ) => void
  handleSmartItsaplanIssueSelect: (issue: ItsaplanIssue, sourceContext: TaskSourceContext) => void
  handleSmartLinearIssueSelect: (issue: LinearIssue) => void
  handleSparseSelectPreset: (preset: SparsePreset | null) => void
  insertComposerFolderPaths: (folderPaths: string[]) => void
  onConnectSelectedProjectGroup: () => Promise<void>
  onConnectSelectedRepo: () => Promise<void>
  prefetchSshConnectedGeneration: number
  resolvePendingSmartGitHubSubmit: () => Promise<PendingSmartGitHubSubmitResolution>
  selectAddedProjectGroup: (groupId: string) => boolean
  selectAddedProjectRepo: (nextRepoId: string) => void
  showProjectRequiredError: () => void
  smartNameSelection: SmartWorkspaceNameSelection | null
  uploadComposerPaths: (
    sourcePaths: string[],
    targetEnvironmentId?: string | null,
    targetConnectionId?: string | null,
    targetRepoPath?: string | null,
    targetWorktreeId?: string | null,
    canReportFailure?: () => boolean
  ) => Promise<{ filePaths: string[]; folderPaths: string[] } | null>
}
