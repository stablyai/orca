import type { NewWorkspaceTarget } from '../../../../../shared/repository/repo-types'
import type { ComposerModel } from '../composer-model'
import type { ComposerAgentRows } from './composer-agent-rows-target'

export type ComposerCardSourceProps = Pick<
  ComposerModel,
  | 'eligibleRepos'
  | 'repoId'
  | 'projectOptions'
  | 'selectedProjectId'
  | 'selectedRepoIsGit'
  | 'projectHostSetupOptions'
  | 'selectedProjectHostSetupId'
  | 'ephemeralVmRecipes'
  | 'selectedEphemeralVmRecipeId'
  | 'ephemeralVmRecipeError'
  | 'name'
  | 'branchNameOverride'
  | 'parentWorktreeId'
  | 'selectedRepoExecutionHostId'
  | 'selectedRepoProjectId'
  | 'smartNameSelection'
  | 'smartNameMode'
  | 'reuseSelectedBranch'
  | 'createMultiple'
  | 'agentPrompt'
  | 'attachmentPaths'
  | 'linkedWorkItem'
  | 'linkPopoverOpen'
  | 'linkQuery'
  | 'filteredLinkItems'
  | 'linkItemsLoading'
  | 'linkDirectLoading'
  | 'normalizedLinkQuery'
  | 'tuiAgent'
  | 'detectedAgentIds'
  | 'advancedOpen'
  | 'setupChoiceRevealRequest'
  | 'projectError'
  | 'creating'
  | 'note'
  | 'baseBranch'
  | 'selectedRepoIsRemote'
  | 'selectedRepoConnectionId'
  | 'selectedRepoSshStatus'
  | 'selectedRepoRequiresConnection'
  | 'selectedRepoConnectInProgress'
  | 'onConnectSelectedRepo'
  | 'startFromResetHint'
  | 'forkPushWarning'
  | 'setupConfig'
  | 'requiresExplicitSetupChoice'
  | 'setupDecision'
  | 'setupAgentStartupPolicy'
  | 'shouldWaitForSetupCheck'
  | 'resolvedSetupDecision'
  | 'createError'
  | 'sparsePresets'
  | 'sparseSelectedPresetId'
>

export type ComposerCardActionProps = {
  showStartIn: boolean
  startIn: NewWorkspaceTarget
  onStartInChange: ComposerModel['setStartIn']
  agentRows?: ComposerAgentRows | null
  selectedRepo?: ComposerModel['selectedRepo'] | null
  onRepoChange: ComposerModel['handleRepoChange']
  onProjectChange: ComposerModel['handleProjectChange']
  onProjectHostSetupChange: ComposerModel['handleProjectHostSetupChange']
  onEphemeralVmRecipeChange: ComposerModel['setSelectedEphemeralVmRecipeId']
  repoBackedSearchRepos?: ComposerModel['eligibleRepos']
  repoBackedSourcesDisabled?: boolean
  allowSmartNameAddProject?: boolean
  smartNameRepoSwitchTarget?: 'project' | 'task-source'
  onNameValueChange: ComposerModel['handleNameValueChange']
  onBranchNameOverrideChange: ComposerModel['handleBranchNameOverrideChange']
  onParentWorktreeIdChange: ComposerModel['setParentWorktreeId']
  onSmartGitHubItemSelect: ComposerModel['handleSmartGitHubItemSelect']
  onSmartGitLabItemSelect: ComposerModel['handleSmartGitLabItemSelect']
  onSmartBranchSelect: ComposerModel['handleSmartBranchSelect']
  onSmartNameModeChange?: ComposerModel['setSmartNameMode']
  onSmartLinearIssueSelect: ComposerModel['handleSmartLinearIssueSelect']
  onSmartJiraIssueSelect: ComposerModel['handleSmartJiraIssueSelect']
  onOpenJiraSettings: ComposerModel['handleOpenJiraSettings']
  smartNameGitHubSourceContext?: ComposerModel['selectedRepoGitHubSourceContext']
  smartNameJiraSourceContext?: ComposerModel['smartNameJiraSourceContext']
  onBaseBranchMrSelect?: ComposerModel['handleBaseBranchMrSelect']
  onClearSmartNameSelection: ComposerModel['handleClearSmartNameSelection']
  reuseEligibleBranch?: ComposerModel['reuseEligibleBranch']
  canReuseSelectedBranch: boolean
  onOpenSelectedBranchWorkspace?: () => void
  onReuseSelectedBranchChange: ComposerModel['handleReuseSelectedBranchChange']
  showCreateMultiple: boolean
  onCreateMultipleChange: ComposerModel['setCreateMultiple']
  onAgentPromptChange: ComposerModel['setAgentPrompt']
  linkedOnlyTemplatePreview: string | null
  getAttachmentLabel: (pathValue: string) => string
  onNativeFileDrop?: ComposerModel['applyNativeDrop']
  onAddAttachment: () => void
  onRemoveAttachment: (pathValue: string) => void
  onRemoveLinkedWorkItem: ComposerModel['handleRemoveLinkedWorkItem']
  onLinkPopoverOpenChange: ComposerModel['handleLinkPopoverChange']
  onLinkQueryChange: ComposerModel['setLinkQuery']
  onSelectLinkedItem: ComposerModel['handleSelectLinkedItem']
  onTuiAgentChange: ComposerModel['setTuiAgent']
  onOpenAgentSettings: ComposerModel['handleOpenAgentSettings']
  onToggleAdvanced: () => void
  onSetupChoiceRevealed: () => void
  createDisabled: boolean
  onNoteChange: ComposerModel['setNote']
  onBaseBranchChange: ComposerModel['handleBaseBranchChange']
  onBaseBranchPrSelect: ComposerModel['handleBaseBranchPrSelect']
  baseBranchLinkedPrNumber: number | null
  branchesEnabled?: boolean
  setupControlsEnabled?: boolean
  defaultSetupDecision?: 'run' | 'skip' | null
  onSetupDecisionChange: ComposerModel['setSetupDecision']
  onSetupAgentStartupPolicyChange: ComposerModel['handleSetupAgentStartupPolicyChange']
  canUseSparseCheckout: boolean
  selectedRepoPath: string | null
  onSparseSelectPreset: ComposerModel['handleSparseSelectPreset']
  sparseControlsEnabled?: boolean
}
