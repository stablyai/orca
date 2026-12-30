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
    | 'selectedRepoConnectionId'
    | 'selectedRepoSshStatus'
    | 'selectedRepoRequiresConnection'
    | 'selectedRepoConnectInProgress'
  > &
  Pick<ComposerGroups['sourceContextState'], 'name' | 'linkedWorkItem' | 'note'> &
  Pick<
    ComposerGroups['workspaceIdentityState'],
    | 'branchNameOverride'
    | 'parentWorktreeId'
    | 'smartNameMode'
    | 'reuseSelectedBranch'
    | 'baseBranch'
    | 'startFromResetHint'
    | 'forkPushWarning'
  > &
  Pick<
    ComposerGroups['asyncComposerState'],
    'createMultiple' | 'advancedOpen' | 'setupChoiceRevealRequest' | 'creating' | 'createError'
  > &
  Pick<
    ComposerGroups['setupScript'],
    | 'setupConfig'
    | 'requiresExplicitSetupChoice'
    | 'shouldWaitForSetupCheck'
    | 'resolvedSetupDecision'
  > &
  Pick<ComposerGroups, 'detectedAgentIds'> &
  Pick<ComposerGroups['sshConnectActions'], 'onConnectSelectedRepo'> &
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
  onSmartMatterIssueSelect: ComposerGroups['issueSourceActions']['handleSmartMatterIssueSelect']
  onOpenJiraSettings: ComposerGroups['composerNavigationActions']['handleOpenJiraSettings']
  smartNameGitHubSourceContext?: ComposerGroups['sourceContextState']['selectedRepoGitHubSourceContext']
  smartNameJiraSourceContext?: ComposerGroups['sourceContextState']['smartNameJiraSourceContext']
  smartNameMatterSourceContext?: ComposerGroups['sourceContextState']['smartNameMatterSourceContext']
  onClearSmartNameSelection: ComposerGroups['issueSourceActions']['handleClearSmartNameSelection']
  reuseEligibleBranch?: ComposerGroups['workspaceIdentityState']['reuseEligibleBranch']
  canReuseSelectedBranch: boolean
  onOpenSelectedBranchWorkspace?: () => void
  onReuseSelectedBranchChange: ComposerGroups['workItemSourceActions']['handleReuseSelectedBranchChange']
  showCreateMultiple: boolean
  onCreateMultipleChange: ComposerGroups['asyncComposerState']['setCreateMultiple']
  onToggleAdvanced: () => void
  onSetupChoiceRevealed: () => void
  createDisabled: boolean
  onNoteChange: ComposerGroups['sourceContextState']['setNote']
  onBaseBranchChange: ComposerGroups['branchStartPointActions']['handleBaseBranchChange']
  branchesEnabled?: boolean
  setupControlsEnabled?: boolean
  setupDecision: ComposerGroups['setupScript']['decision']
  defaultSetupDecision?: ComposerGroups['setupScript']['defaultDecision']
  onSetupDecisionChange: ComposerGroups['setupScript']['setDecision']
  setupAgentStartupPolicy: ComposerGroups['setupAgentStartupPolicy']['policy']
  onSetupAgentStartupPolicyChange: ComposerGroups['setupAgentStartupPolicy']['changePolicy']
  canUseSparseCheckout: boolean
  sparsePresets: ComposerGroups['sparseCheckout']['presets']
  sparseSelectedPresetId: ComposerGroups['sparseCheckout']['selectedPresetId']
  sparseSelectedPresetName: ComposerGroups['sparseCheckout']['selectedPresetName']
  onSparseSelectPreset: ComposerGroups['sparseCheckout']['select']
  sparseControlsEnabled?: boolean
}
