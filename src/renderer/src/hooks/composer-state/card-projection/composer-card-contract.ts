import type { ComposerGroups } from '../composer-groups'
import type { ComposerAgentRows } from './composer-agent-rows-target'

export type ComposerCardSourceProps = Pick<ComposerGroups['composerTargetStore'], 'eligibleRepos'> &
  Pick<ComposerGroups['initialTargetState'], 'projectError'> &
  Pick<
    ComposerGroups['runtimeTargetSelection'],
    | 'repoId'
    | 'projectOptions'
    | 'selectedProjectId'
    | 'selectedRepoIsGit'
    | 'projectHostSetupOptions'
    | 'selectedProjectHostSetupId'
    | 'ephemeralVmRecipes'
    | 'selectedEphemeralVmRecipeId'
    | 'ephemeralVmRecipeError'
    | 'selectedRepoExecutionHostId'
    | 'selectedRepoProjectId'
    | 'selectedRepoIsRemote'
    | 'selectedRepoConnectionId'
    | 'selectedRepoSshStatus'
    | 'selectedRepoRequiresConnection'
    | 'selectedRepoConnectInProgress'
  > &
  Pick<
    ComposerGroups['sourceContextState'],
    'name' | 'agentPrompt' | 'attachmentPaths' | 'linkedWorkItem' | 'note'
  > &
  Pick<
    ComposerGroups['workspaceIdentityState'],
    | 'branchNameOverride'
    | 'parentWorktreeId'
    | 'smartNameMode'
    | 'reuseSelectedBranch'
    | 'tuiAgent'
    | 'detectedAgentIds'
    | 'baseBranch'
    | 'startFromResetHint'
    | 'forkPushWarning'
  > &
  Pick<
    ComposerGroups['asyncComposerState'],
    | 'createMultiple'
    | 'linkPopoverOpen'
    | 'linkQuery'
    | 'linkItemsLoading'
    | 'linkDirectLoading'
    | 'advancedOpen'
    | 'setupChoiceRevealRequest'
    | 'creating'
    | 'setupDecision'
    | 'setupAgentStartupPolicy'
    | 'createError'
    | 'sparseSelectedPresetId'
  > &
  Pick<
    ComposerGroups['derivedComposerState'],
    | 'filteredLinkItems'
    | 'normalizedLinkQuery'
    | 'setupConfig'
    | 'requiresExplicitSetupChoice'
    | 'shouldWaitForSetupCheck'
    | 'resolvedSetupDecision'
    | 'sparsePresets'
  > &
  Pick<ComposerGroups['hostRuntimeEffects'], 'onConnectSelectedRepo'> &
  Pick<ComposerGroups['issueSourceActions'], 'smartNameSelection'>

export type ComposerCardActionProps = {
  agentRows?: ComposerAgentRows | null
  selectedRepo?: ComposerGroups['runtimeTargetSelection']['selectedRepo'] | null
  onRepoChange: ComposerGroups['targetChangeActions']['handleRepoChange']
  onProjectChange: ComposerGroups['projectTargetActions']['handleProjectChange']
  onProjectHostSetupChange: ComposerGroups['targetChangeActions']['handleProjectHostSetupChange']
  onEphemeralVmRecipeChange: ComposerGroups['runtimeTargetSelection']['setSelectedEphemeralVmRecipeId']
  repoBackedSearchRepos?: ComposerGroups['composerTargetStore']['eligibleRepos']
  repoBackedSourcesDisabled?: boolean
  allowSmartNameAddProject?: boolean
  smartNameRepoSwitchTarget?: 'project' | 'task-source'
  onNameValueChange: ComposerGroups['sourceIdentityActions']['handleNameValueChange']
  onBranchNameOverrideChange: ComposerGroups['sourceIdentityActions']['handleBranchNameOverrideChange']
  onParentWorktreeIdChange: ComposerGroups['workspaceIdentityState']['setParentWorktreeId']
  onSmartGitHubItemSelect: ComposerGroups['githubProviderSelection']['handleSmartGitHubItemSelect']
  onSmartGitLabItemSelect: ComposerGroups['gitlabProviderSelection']['handleSmartGitLabItemSelect']
  onSmartBranchSelect: ComposerGroups['workItemSourceActions']['handleSmartBranchSelect']
  onSmartNameModeChange?: ComposerGroups['workspaceIdentityState']['setSmartNameMode']
  onSmartLinearIssueSelect: ComposerGroups['issueSourceActions']['handleSmartLinearIssueSelect']
  onSmartJiraIssueSelect: ComposerGroups['issueSourceActions']['handleSmartJiraIssueSelect']
  onOpenJiraSettings: ComposerGroups['composerNavigationActions']['handleOpenJiraSettings']
  smartNameGitHubSourceContext?: ComposerGroups['sourceContextState']['selectedRepoGitHubSourceContext']
  smartNameJiraSourceContext?: ComposerGroups['sourceContextState']['smartNameJiraSourceContext']
  onBaseBranchMrSelect?: ComposerGroups['branchStartPointActions']['handleBaseBranchMrSelect']
  onClearSmartNameSelection: ComposerGroups['issueSourceActions']['handleClearSmartNameSelection']
  reuseEligibleBranch?: ComposerGroups['workspaceIdentityState']['reuseEligibleBranch']
  canReuseSelectedBranch: boolean
  onOpenSelectedBranchWorkspace?: () => void
  onReuseSelectedBranchChange: ComposerGroups['workItemSourceActions']['handleReuseSelectedBranchChange']
  showCreateMultiple: boolean
  onCreateMultipleChange: ComposerGroups['asyncComposerState']['setCreateMultiple']
  onAgentPromptChange: ComposerGroups['sourceContextState']['setAgentPrompt']
  linkedOnlyTemplatePreview: string | null
  getAttachmentLabel: (pathValue: string) => string
  onNativeFileDrop?: ComposerGroups['attachmentDropState']['applyNativeDrop']
  onAddAttachment: () => void
  onRemoveAttachment: (pathValue: string) => void
  onRemoveLinkedWorkItem: ComposerGroups['sourceIdentityActions']['handleRemoveLinkedWorkItem']
  onLinkPopoverOpenChange: ComposerGroups['sourceIdentityActions']['handleLinkPopoverChange']
  onLinkQueryChange: ComposerGroups['asyncComposerState']['setLinkQuery']
  onSelectLinkedItem: ComposerGroups['sourceIdentityActions']['handleSelectLinkedItem']
  onTuiAgentChange: ComposerGroups['workspaceIdentityState']['setTuiAgent']
  onOpenAgentSettings: ComposerGroups['composerNavigationActions']['handleOpenAgentSettings']
  onToggleAdvanced: () => void
  onSetupChoiceRevealed: () => void
  createDisabled: boolean
  onNoteChange: ComposerGroups['sourceContextState']['setNote']
  onBaseBranchChange: ComposerGroups['branchStartPointActions']['handleBaseBranchChange']
  onBaseBranchPrSelect: ComposerGroups['branchStartPointActions']['handleBaseBranchPrSelect']
  baseBranchLinkedPrNumber: number | null
  branchesEnabled?: boolean
  setupControlsEnabled?: boolean
  defaultSetupDecision?: 'run' | 'skip' | null
  onSetupDecisionChange: ComposerGroups['asyncComposerState']['setSetupDecision']
  onSetupAgentStartupPolicyChange: ComposerGroups['providerRuntimeSync']['handleSetupAgentStartupPolicyChange']
  canUseSparseCheckout: boolean
  selectedRepoPath: string | null
  onSparseSelectPreset: ComposerGroups['branchStartPointActions']['handleSparseSelectPreset']
  sparseControlsEnabled?: boolean
}
