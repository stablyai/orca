import { composerSetupCardProps } from './composer-setup-card-props'
import { resolveComposerAttachmentTarget } from '../attachments/composer-attachment-target'
import { getAttachmentLabel } from '@/lib/workspace/creation/new-workspace'
import { getQuickComposerCreateDisabled } from '@/lib/workspace/creation/new-workspace-create-gates'
import type { ComposerGroups } from '../composer-groups'
import { resolveComposerAgentRows } from './composer-agent-rows-target'
import type { ComposerCardActionProps, ComposerCardSourceProps } from './composer-card-contract'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { worktreeOwnerHostIds } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useAppStore } from '@/store/index'
import { composerPickerRepos } from '../workspace-target/composer-picker-repos'

export function buildComposerCardProps(groups: ComposerGroups) {
  const { eligibleRepos, closeModal, onCreated } = groups.composerTargetStore
  const { projectError } = groups.initialTargetState
  const {
    ephemeralVmRecipeError,
    ephemeralVmRecipes,
    ephemeralVmsEnabled,
    folderDetectedAgentIds,
    folderSourceRepos,
    folderTargetConnectInProgress,
    folderTargetConnectionId,
    folderTargetIsRemote,
    folderTargetRequiresConnection,
    folderTargetSshStatus,
    isProjectGroupTarget,
    pathStatusProjectError,
    projectHostSetupOptions,
    projectOptions,
    repoId,
    selectedEphemeralVmRecipeId,
    selectedProjectHostSetupId,
    selectedProjectId,
    selectedRepo,
    selectedRepoConnectInProgress,
    selectedRepoConnectionId,
    selectedRepoIsGit,
    selectedRepoProjectId,
    selectedRepoRequiresConnection,
    selectedTargetNeedsVisibleHost,
    selectedRepoSshStatus,
    setSelectedEphemeralVmRecipeId
  } = groups.runtimeTargetSelection
  const {
    agentPrompt,
    attachmentPaths,
    linkedWorkItem,
    name,
    note,
    selectedRepoGitHubSourceContext,
    setAgentPrompt,
    setAttachmentPaths,
    setNote,
    smartNameJiraSourceContext
  } = groups.sourceContextState
  const {
    baseBranch,
    branchNameOverride,
    parentWorktreeId,
    detectedAgentIds,
    forkPushWarning,
    reuseEligibleBranch,
    reuseSelectedBranch,
    sourceIntentBlocksCreate,
    setParentWorktreeId,
    setSmartNameMode,
    setTuiAgent,
    smartNameMode,
    startFromResetHint,
    tuiAgent
  } = groups.workspaceIdentityState
  const {
    advancedOpen,
    setupChoiceRevealRequest,
    clearSetupChoiceReveal,
    createError,
    createMultiple,
    creating,
    linkDirectLoading,
    linkItemsLoading,
    linkPopoverOpen,
    linkQuery,
    setAdvancedOpen,
    setCreateMultiple,
    setLinkQuery,
    sparseSelectedPresetId
  } = groups.asyncComposerState
  const {
    filteredLinkItems,
    linkedOnlyTemplatePrompt,
    normalizedLinkQuery,
    sparseError,
    shouldApplyLinkedOnlyTemplate,
    workspaceSeedName,
    sparsePresets,
    groupSetup
  } = groups.derivedComposerState
  const { onConnectSelectedProjectGroup, onConnectSelectedRepo } = groups.hostRuntimeEffects
  const {
    handleBranchNameOverrideChange,
    handleLinkPopoverChange,
    handleNameValueChange,
    handleRemoveLinkedWorkItem,
    handleSelectLinkedItem
  } = groups.sourceIdentityActions
  const { handleAddAttachment } = groups.attachmentDropState
  const { handleFolderSourceRepoChange, handleProjectHostSetupChange, handleRepoChange } =
    groups.targetChangeActions
  const { handleProjectChange } = groups.projectTargetActions
  const {
    handleBaseBranchChange,
    handleBaseBranchMrSelect,
    handleBaseBranchPrSelect,
    handleSparseSelectPreset
  } = groups.branchStartPointActions
  const { handleSmartGitHubItemSelect } = groups.githubProviderSelection
  const { handleSmartGitLabItemSelect } = groups.gitlabProviderSelection
  const { handleReuseSelectedBranchChange, handleSmartBranchSelect } = groups.workItemSourceActions
  const {
    handleClearSmartNameSelection,
    handleSmartJiraIssueSelect,
    handleSmartLinearIssueSelect,
    smartNameSelection
  } = groups.issueSourceActions
  const { folderCreateDisabled, handleOpenAgentSettings, handleOpenJiraSettings } =
    groups.composerNavigationActions

  const attachmentTarget = resolveComposerAttachmentTarget(groups)
  const targetHostId = attachmentTarget.hostId
  const existingBranchWorkspace =
    reuseSelectedBranch && reuseEligibleBranch && targetHostId
      ? selectWorktreesByRepo(useAppStore.getState())[repoId]?.find(
          (worktree) =>
            worktreeOwnerHostIds(worktree).includes(targetHostId) &&
            worktree.branch.replace(/^refs\/heads\//, '') === reuseEligibleBranch
        )
      : undefined

  const repoCreateDisabled = getQuickComposerCreateDisabled({
    repoId,
    workspaceSeedName,
    creating,
    sourceIntentBlocksCreate,
    selectedRepoRequiresConnection,
    selectedTargetNeedsVisibleHost,
    sparseError
  })
  const createDisabled = isProjectGroupTarget ? folderCreateDisabled : repoCreateDisabled
  const cardProps: ComposerCardSourceProps & ComposerCardActionProps = {
    eligibleRepos: isProjectGroupTarget
      ? folderSourceRepos
      : composerPickerRepos(eligibleRepos, repoId),
    selectedRepo: isProjectGroupTarget
      ? (folderSourceRepos.find((repo) => repo.id === repoId) ?? null)
      : (selectedRepo ?? null),
    repoId,
    projectOptions,
    selectedProjectId,
    selectedRepoIsGit: isProjectGroupTarget ? true : selectedRepoIsGit,
    onRepoChange: isProjectGroupTarget ? handleFolderSourceRepoChange : handleRepoChange,
    onProjectChange: handleProjectChange,
    projectHostSetupOptions: isProjectGroupTarget ? [] : projectHostSetupOptions,
    selectedProjectHostSetupId: isProjectGroupTarget ? null : selectedProjectHostSetupId,
    onProjectHostSetupChange: handleProjectHostSetupChange,
    ephemeralVmRecipes: isProjectGroupTarget || !ephemeralVmsEnabled ? [] : ephemeralVmRecipes,
    selectedEphemeralVmRecipeId:
      isProjectGroupTarget || !ephemeralVmsEnabled ? null : selectedEphemeralVmRecipeId,
    onEphemeralVmRecipeChange: setSelectedEphemeralVmRecipeId,
    ephemeralVmRecipeError:
      isProjectGroupTarget || !ephemeralVmsEnabled ? null : ephemeralVmRecipeError,
    repoBackedSearchRepos: isProjectGroupTarget ? folderSourceRepos : undefined,
    repoBackedSourcesDisabled: isProjectGroupTarget ? folderSourceRepos.length === 0 : false,
    allowSmartNameAddProject: !isProjectGroupTarget,
    smartNameRepoSwitchTarget: isProjectGroupTarget ? 'task-source' : 'project',
    name,
    onNameValueChange: handleNameValueChange,
    branchNameOverride: isProjectGroupTarget ? undefined : branchNameOverride,
    onBranchNameOverrideChange: isProjectGroupTarget ? () => {} : handleBranchNameOverrideChange,
    parentWorktreeId: isProjectGroupTarget ? null : parentWorktreeId,
    onParentWorktreeIdChange: isProjectGroupTarget ? () => {} : setParentWorktreeId,
    selectedRepoExecutionHostId: attachmentTarget.hostId,
    selectedRepoProjectId: isProjectGroupTarget ? null : selectedRepoProjectId,
    onSmartGitHubItemSelect: handleSmartGitHubItemSelect,
    onSmartGitLabItemSelect: handleSmartGitLabItemSelect,
    onSmartBranchSelect: isProjectGroupTarget ? () => {} : handleSmartBranchSelect,
    onSmartNameModeChange: setSmartNameMode,
    onSmartLinearIssueSelect: handleSmartLinearIssueSelect,
    onSmartJiraIssueSelect: handleSmartJiraIssueSelect,
    onOpenJiraSettings: handleOpenJiraSettings,
    smartNameGitHubSourceContext: selectedRepoGitHubSourceContext,
    smartNameJiraSourceContext,
    smartNameMode,
    smartNameSelection,
    onClearSmartNameSelection: handleClearSmartNameSelection,
    reuseEligibleBranch: isProjectGroupTarget ? null : reuseEligibleBranch,
    canReuseSelectedBranch:
      !isProjectGroupTarget &&
      reuseEligibleBranch !== null &&
      smartNameSelection?.kind === 'branch',
    reuseSelectedBranch,
    onReuseSelectedBranchChange: handleReuseSelectedBranchChange,
    onOpenSelectedBranchWorkspace:
      existingBranchWorkspace && !isProjectGroupTarget
        ? () => {
            if (
              activateAndRevealWorktree(existingBranchWorkspace.id, {
                executionHostId: attachmentTarget.hostId ?? undefined,
                navigationIntent: 'user-open'
              }) !== false
            ) {
              closeModal()
              onCreated?.()
            }
          }
        : undefined,
    // Create multiple applies to Git worktrees; folder creation still closes afterward.
    showCreateMultiple: !isProjectGroupTarget,
    createMultiple,
    onCreateMultipleChange: setCreateMultiple,
    agentPrompt,
    onAgentPromptChange: setAgentPrompt,
    linkedOnlyTemplatePreview: shouldApplyLinkedOnlyTemplate ? linkedOnlyTemplatePrompt : null,
    attachmentPaths,
    getAttachmentLabel,
    // Quick create has no attachment display or launch-prompt destination.
    onNativeFileDrop: undefined,
    onAddAttachment: () => void handleAddAttachment(),
    onRemoveAttachment: (pathValue) =>
      setAttachmentPaths((current) => current.filter((currentPath) => currentPath !== pathValue)),
    linkedWorkItem,
    onRemoveLinkedWorkItem: handleRemoveLinkedWorkItem,
    linkPopoverOpen,
    onLinkPopoverOpenChange: handleLinkPopoverChange,
    linkQuery,
    onLinkQueryChange: setLinkQuery,
    filteredLinkItems,
    linkItemsLoading,
    linkDirectLoading,
    normalizedLinkQuery,
    onSelectLinkedItem: handleSelectLinkedItem,
    tuiAgent,
    onTuiAgentChange: setTuiAgent,
    detectedAgentIds: isProjectGroupTarget ? folderDetectedAgentIds : detectedAgentIds,
    agentRows: resolveComposerAgentRows(groups),
    onOpenAgentSettings: handleOpenAgentSettings,
    advancedOpen,
    setupChoiceRevealRequest,
    onSetupChoiceRevealed: clearSetupChoiceReveal,
    onToggleAdvanced: () => setAdvancedOpen((current) => !current),
    createDisabled,
    projectError: isProjectGroupTarget ? pathStatusProjectError : projectError,
    creating,
    baseBranch: isProjectGroupTarget ? undefined : baseBranch,
    onBaseBranchChange: isProjectGroupTarget ? () => {} : handleBaseBranchChange,
    onBaseBranchPrSelect: isProjectGroupTarget ? () => {} : handleBaseBranchPrSelect,
    onBaseBranchMrSelect: isProjectGroupTarget ? () => {} : handleBaseBranchMrSelect,
    baseBranchLinkedPrNumber:
      linkedWorkItem?.type === 'pr' && baseBranch ? linkedWorkItem.number : null,
    selectedRepoPath: attachmentTarget.path,
    selectedRepoIsRemote: isProjectGroupTarget
      ? folderTargetIsRemote
      : Boolean(selectedRepo?.connectionId),
    selectedRepoConnectionId: isProjectGroupTarget
      ? folderTargetConnectionId
      : selectedRepoConnectionId,
    selectedRepoSshStatus: isProjectGroupTarget ? folderTargetSshStatus : selectedRepoSshStatus,
    selectedRepoRequiresConnection: isProjectGroupTarget
      ? folderTargetRequiresConnection
      : selectedRepoRequiresConnection,
    selectedRepoConnectInProgress: isProjectGroupTarget
      ? folderTargetConnectInProgress
      : selectedRepoConnectInProgress,
    onConnectSelectedRepo: isProjectGroupTarget
      ? onConnectSelectedProjectGroup
      : onConnectSelectedRepo,
    startFromResetHint: isProjectGroupTarget ? null : startFromResetHint,
    forkPushWarning: isProjectGroupTarget ? null : forkPushWarning,
    note,
    onNoteChange: setNote,
    ...composerSetupCardProps(groups),
    createError,
    canUseSparseCheckout: isProjectGroupTarget
      ? false
      : selectedRepoIsGit && !selectedRepo?.connectionId,
    sparsePresets: isProjectGroupTarget ? [] : sparsePresets,
    sparseSelectedPresetId: isProjectGroupTarget ? null : sparseSelectedPresetId,
    onSparseSelectPreset: isProjectGroupTarget ? () => {} : handleSparseSelectPreset,
    branchesEnabled: !isProjectGroupTarget,
    setupControlsEnabled: !isProjectGroupTarget || groupSetup.support === 'supported',
    sparseControlsEnabled: !isProjectGroupTarget
  }

  return { cardProps, createDisabled }
}
