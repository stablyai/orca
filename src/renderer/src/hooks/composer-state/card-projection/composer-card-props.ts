import { composerSetupCardProps } from './composer-setup-card-props'
import { resolveComposerAttachmentTarget } from '../attachments/composer-attachment-target'
import { getAttachmentLabel } from '@/lib/workspace/creation/new-workspace'
import { getQuickComposerCreateDisabled } from '@/lib/workspace/creation/new-workspace-create-gates'
import type { ComposerModel } from '../composer-model'
import { resolveComposerAgentRows } from './composer-agent-rows-target'
import type { ComposerCardActionProps, ComposerCardSourceProps } from './composer-card-contract'
import { navigateWithActivation } from '@/lib/workspace/activation/deferred-workspace-navigation'
import { findIndexedWorktreeOwnerForHost } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { canActivateWorktree } from '@/lib/workspace/activation/workspace-navigation-target'
import { worktreeOwnerHostIds } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useAppStore } from '@/store/index'
import { composerPickerRepos } from '../workspace-target/composer-picker-repos'

export function buildComposerCardProps(state: ComposerModel) {
  const attachmentTarget = resolveComposerAttachmentTarget(state)
  const targetHostId = attachmentTarget.hostId
  const existingBranchWorkspace =
    state.reuseSelectedBranch && state.reuseEligibleBranch && targetHostId
      ? selectWorktreesByRepo(useAppStore.getState())[state.repoId]?.find(
          (worktree) =>
            worktreeOwnerHostIds(worktree).includes(targetHostId) &&
            worktree.branch.replace(/^refs\/heads\//, '') === state.reuseEligibleBranch
        )
      : undefined
  const {
    advancedOpen,
    setupChoiceRevealRequest,
    clearSetupChoiceReveal,
    agentPrompt,
    attachmentPaths,
    baseBranch,
    branchNameOverride,
    parentWorktreeId,
    createError,
    createMultiple,
    creating,
    detectedAgentIds,
    eligibleRepos,
    ephemeralVmRecipeError,
    ephemeralVmRecipes,
    ephemeralVmsEnabled,
    filteredLinkItems,
    folderDetectedAgentIds,
    folderSourceRepos,
    folderCreateDisabled,
    folderTargetConnectInProgress,
    folderTargetConnectionId,
    folderTargetIsRemote,
    folderTargetRequiresConnection,
    folderTargetSshStatus,
    forkPushWarning,
    handleAddAttachment,
    handleBaseBranchChange,
    handleBaseBranchMrSelect,
    handleBaseBranchPrSelect,
    handleBranchNameOverrideChange,
    handleClearSmartNameSelection,
    handleFolderSourceRepoChange,
    handleLinkPopoverChange,
    handleNameValueChange,
    handleOpenAgentSettings,
    handleOpenJiraSettings,
    handleProjectChange,
    handleProjectHostSetupChange,
    handleRemoveLinkedWorkItem,
    handleRepoChange,
    handleReuseSelectedBranchChange,
    handleSelectLinkedItem,
    handleSmartBranchSelect,
    handleSmartGitHubItemSelect,
    handleSmartGitLabItemSelect,
    handleSmartJiraIssueSelect,
    handleSmartLinearIssueSelect,
    handleSparseSelectPreset,
    isProjectGroupTarget,
    linkDirectLoading,
    linkItemsLoading,
    linkPopoverOpen,
    linkQuery,
    linkedOnlyTemplatePrompt,
    linkedWorkItem,
    name,
    normalizedLinkQuery,
    note,
    onConnectSelectedProjectGroup,
    onConnectSelectedRepo,
    pathStatusProjectError,
    projectError,
    projectHostSetupOptions,
    projectOptions,
    repoId,
    reuseEligibleBranch,
    reuseSelectedBranch,
    selectedEphemeralVmRecipeId,
    selectedProjectHostSetupId,
    selectedProjectId,
    selectedRepo,
    selectedRepoConnectInProgress,
    selectedRepoConnectionId,
    selectedRepoGitHubSourceContext,
    selectedRepoIsGit,
    selectedRepoProjectId,
    selectedRepoRequiresConnection,
    sourceIntentBlocksCreate,
    sparseError,
    selectedTargetNeedsVisibleHost,
    selectedRepoSshStatus,
    setAdvancedOpen,
    setAgentPrompt,
    setAttachmentPaths,
    setCreateMultiple,
    setLinkQuery,
    setNote,
    setParentWorktreeId,
    setSelectedEphemeralVmRecipeId,
    setSmartNameMode,
    setTuiAgent,
    shouldApplyLinkedOnlyTemplate,
    workspaceSeedName,
    smartNameJiraSourceContext,
    smartNameMode,
    smartNameSelection,
    sparsePresets,
    sparseSelectedPresetId,
    startFromResetHint,
    tuiAgent
  } = state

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
      targetHostId && existingBranchWorkspace && !isProjectGroupTarget
        ? () => {
            const { activeModal, modalData } = useAppStore.getState()
            const isCurrent = () => {
              const current = useAppStore.getState()
              const row = findIndexedWorktreeOwnerForHost(
                selectWorktreesByRepo(current),
                existingBranchWorkspace.id,
                targetHostId
              )
              return (
                !state.isSubmissionCancelled() &&
                current.activeModal === activeModal &&
                current.modalData === modalData &&
                !!row &&
                row.branch.replace(/^refs\/heads\//, '') === reuseEligibleBranch &&
                canActivateWorktree(current, row)
              )
            }
            navigateWithActivation(({ activateAndRevealWorktree }) => {
              if (
                activateAndRevealWorktree(existingBranchWorkspace.id, {
                  executionHostId: targetHostId,
                  navigationIntent: 'user-open'
                }) !== false
              ) {
                state.closeModal()
                state.onCreated?.()
              }
            }, isCurrent)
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
    agentRows: resolveComposerAgentRows(state),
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
    ...composerSetupCardProps(state),
    createError,
    canUseSparseCheckout: isProjectGroupTarget
      ? false
      : selectedRepoIsGit && !selectedRepo?.connectionId,
    sparsePresets: isProjectGroupTarget ? [] : sparsePresets,
    sparseSelectedPresetId: isProjectGroupTarget ? null : sparseSelectedPresetId,
    onSparseSelectPreset: isProjectGroupTarget ? () => {} : handleSparseSelectPreset,
    branchesEnabled: !isProjectGroupTarget,
    setupControlsEnabled: !isProjectGroupTarget || state.groupSetup.support === 'supported',
    sparseControlsEnabled: !isProjectGroupTarget
  }

  return { cardProps, createDisabled }
}
