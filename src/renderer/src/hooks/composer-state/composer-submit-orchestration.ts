import type { ComposerTargetState } from './composer-target-state-contract'
import type { ComposerExternalSyncState } from './composer-external-sync-contract'
import type { ComposerSourceState } from './composer-source-state-contract'
import type { ComposerSubmitState } from './composer-submit-state-contract'
import { useFolderSubmitOrchestration } from './submission/folder-submit-orchestration'
import { useMultipleCreateReset } from './submission/multiple-create-reset'
import { useQuickSubmitSourcePreparation } from './submission/quick-submit-source-preparation'
import { useQuickSubmitPreparation } from './submission/quick-submit-preparation'
import { useQuickCreationExecution } from './submission/quick-creation-execution'
import { useQuickSubmitAction } from './submission/quick-submit-action'
import { useEffect } from 'react'
import { preloadWorktreeCreationExecute } from '@/lib/workspace/creation/worktree-creation-flow'

// Top-level so React Compiler compiles the hook without dynamic-import bailouts.
const preloadComposerSubmitPipeline = (): void => {
  preloadWorktreeCreationExecute()
  void import('./submission/quick-startup-plan').catch(() => undefined)
  void import('@/components/sidebar/workspace-creation/folder/folder-workspace-composer-submit').catch(
    () => undefined
  )
  void import('@/lib/workspace/creation/setup/workspace-setup-trust').catch(() => undefined)
}

export function useComposerSubmitOrchestration(
  target: ComposerTargetState,
  external: ComposerExternalSyncState,
  source: ComposerSourceState
): ComposerSubmitState {
  // Warm the create pipeline while the composer is open so Create starts without a chunk load.
  useEffect(preloadComposerSubmitPipeline, [])
  const folderSubmitOrchestration = useFolderSubmitOrchestration({
    groupSetup: target.derivedComposerState.groupSetup,
    revealSetupChoice: target.asyncComposerState.revealSetupChoice,
    clearNewWorkspaceDraft: target.composerTargetStore.clearNewWorkspaceDraft,
    createFolderWorkspace: target.composerTargetStore.createFolderWorkspace,
    decisions: target.composerTargetStore.decisions,
    disabledTuiAgents: target.workspaceIdentityState.disabledTuiAgents,
    folderCreateDisabled: source.composerNavigationActions.folderCreateDisabled,
    folderSourceRepos: target.runtimeTargetSelection.folderSourceRepos,
    folderTargetIsRemote: target.runtimeTargetSelection.folderTargetIsRemote,
    folderTargetRuntimeEnvironmentId:
      target.runtimeTargetSelection.folderTargetRuntimeEnvironmentId,
    isSubmissionCancelled: target.composerTargetStore.isSubmissionCancelled,
    lastAutoNameRef: target.asyncComposerState.lastAutoNameRef,
    linkedWorkItem: target.sourceContextState.linkedWorkItem,
    name: target.sourceContextState.name,
    note: target.sourceContextState.note,
    onCreated: target.composerTargetStore.onCreated,
    persistDraft: target.composerTargetStore.persistDraft,
    resolvePendingSmartGitHubSubmit:
      external.githubSubmitResolution.resolvePendingSmartGitHubSubmit,
    selectedProjectGroup: target.initialTargetState.selectedProjectGroup,
    setCreateError: target.asyncComposerState.setCreateError,
    setCreating: target.asyncComposerState.setCreating,
    settings: target.composerTargetStore.settings,
    taskSourceContext: target.sourceContextState.taskSourceContext,
    telemetrySource: target.composerTargetStore.telemetrySource
  })
  const multipleCreateReset = useMultipleCreateReset({
    handleClearSmartNameSelection: source.issueSourceActions.handleClearSmartNameSelection,
    lastAutoNameRef: target.asyncComposerState.lastAutoNameRef,
    nameInputRef: target.asyncComposerState.nameInputRef,
    setAgentPrompt: target.sourceContextState.setAgentPrompt,
    setAttachmentPaths: target.sourceContextState.setAttachmentPaths,
    setCreateError: target.asyncComposerState.setCreateError,
    setName: target.sourceContextState.setName,
    setNote: target.sourceContextState.setNote
  })
  const quickSubmitSourcePreparation = useQuickSubmitSourcePreparation({
    baseBranch: target.workspaceIdentityState.baseBranch,
    branchNameOverride: target.workspaceIdentityState.branchNameOverride,
    compareBaseRef: target.workspaceIdentityState.compareBaseRef,
    disabledTuiAgents: target.workspaceIdentityState.disabledTuiAgents,
    effectiveLinkedPR: target.derivedComposerState.effectiveLinkedPR,
    decisions: target.composerTargetStore.decisions,
    fallbackCreatureName: target.derivedComposerState.fallbackCreatureName,
    lastAutoNameRef: target.asyncComposerState.lastAutoNameRef,
    linkedGitLabMR: target.workspaceIdentityState.linkedGitLabMR,
    linkedWorkItem: target.sourceContextState.linkedWorkItem,
    name: target.sourceContextState.name,
    parsedLinkedIssueNumber: target.derivedComposerState.parsedLinkedIssueNumber,
    pushTarget: target.workspaceIdentityState.pushTarget
  })
  const quickSubmitPreparation = useQuickSubmitPreparation({
    branchIntent: target.workspaceIdentityState.branchIntent,
    branchAutoNameRef: target.asyncComposerState.branchAutoNameRef,
    branchNameOverridePreservesNameEdits:
      target.workspaceIdentityState.branchNameOverridePreservesNameEdits,
    checkedHooksContextKey: target.asyncComposerState.checkedHooksContextKey,
    commitHookCheckIfCurrent: target.providerRuntimeSync.commitHookCheckIfCurrent,
    enableIssueAutomation: target.composerTargetStore.enableIssueAutomation,
    isSubmissionCancelled: target.composerTargetStore.isSubmissionCancelled,
    loadHookCheckForRepo: target.providerRuntimeSync.loadHookCheckForRepo,
    name: target.sourceContextState.name,
    note: target.sourceContextState.note,
    parentBranchPrefill: target.workspaceIdentityState.parentBranchPrefill,
    prepareQuickSubmitSource: quickSubmitSourcePreparation.prepareQuickSubmitSource,
    repoId: target.initialTargetState.repoId,
    resolvedSetupDecision: target.derivedComposerState.resolvedSetupDecision,
    selectedRepo: target.runtimeTargetSelection.selectedRepo,
    selectedRepoExecutionHostId: target.runtimeTargetSelection.selectedRepoExecutionHostId,
    selectedRepoHookContextKey: target.runtimeTargetSelection.selectedRepoHookContextKey,
    selectedRepoIsGit: target.runtimeTargetSelection.selectedRepoIsGit,
    revealSetupChoice: target.asyncComposerState.revealSetupChoice,
    settings: target.composerTargetStore.settings,
    setupConfig: target.derivedComposerState.setupConfig,
    setupSupport: target.derivedComposerState.setupSupport,
    setupDecision: target.asyncComposerState.setupDecision,
    setupPolicy: target.derivedComposerState.setupPolicy,
    smartNameMode: target.workspaceIdentityState.smartNameMode
  })
  const quickCreationExecution = useQuickCreationExecution({
    clearNewWorkspaceDraft: target.composerTargetStore.clearNewWorkspaceDraft,
    createMultiple: target.asyncComposerState.createMultiple,
    effectivePresetId: target.derivedComposerState.effectivePresetId,
    ephemeralVmRecipes: target.runtimeTargetSelection.ephemeralVmRecipes,
    ephemeralVmsEnabled: target.runtimeTargetSelection.ephemeralVmsEnabled,
    isSubmissionCancelled: target.composerTargetStore.isSubmissionCancelled,
    linkedGitLabIssue: target.workspaceIdentityState.linkedGitLabIssue,
    linkedGitLabMR: target.workspaceIdentityState.linkedGitLabMR,
    normalizedSparseDirectories: target.derivedComposerState.normalizedSparseDirectories,
    onCreated: target.composerTargetStore.onCreated,
    parentWorktreeId: target.workspaceIdentityState.parentWorktreeId,
    persistDraft: target.composerTargetStore.persistDraft,
    persistSetupAgentStartupPolicy: target.providerRuntimeSync.persistSetupAgentStartupPolicy,
    prepareQuickSubmit: quickSubmitPreparation.prepareQuickSubmit,
    resetForNextCreate: multipleCreateReset.resetForNextCreate,
    resolvedInitialWorkspaceStatus: target.initialTargetState.resolvedInitialWorkspaceStatus,
    selectedEphemeralVmRecipeId: target.runtimeTargetSelection.selectedEphemeralVmRecipeId,
    selectedRepoAgentLaunchFact: target.runtimeTargetSelection.selectedRepoAgentLaunchFact,
    selectedRepoExecutionHostId: target.runtimeTargetSelection.selectedRepoExecutionHostId,
    selectedRepoIsGit: target.runtimeTargetSelection.selectedRepoIsGit,
    selectedRepoIsRemote: target.runtimeTargetSelection.selectedRepoIsRemote,
    selectedRepoTarget: target.runtimeTargetSelection.selectedRepoTarget,
    selectedRepoStartupShell: target.runtimeTargetSelection.selectedRepoStartupShell,
    selectedWorkspaceTarget: target.runtimeTargetSelection.selectedWorkspaceTarget,
    settings: target.composerTargetStore.settings,
    sparseEnabled: target.asyncComposerState.sparseEnabled,
    taskSourceContext: target.sourceContextState.taskSourceContext,
    telemetrySource: target.composerTargetStore.telemetrySource
  })
  const quickSubmitAction = useQuickSubmitAction({
    baseBranch: target.workspaceIdentityState.baseBranch,
    effectiveLinkedPR: target.derivedComposerState.effectiveLinkedPR,
    executeQuickCreation: quickCreationExecution.executeQuickCreation,
    fallbackCreatureName: target.derivedComposerState.fallbackCreatureName,
    isProjectGroupTarget: target.runtimeTargetSelection.isProjectGroupTarget,
    isSubmissionCancelled: target.composerTargetStore.isSubmissionCancelled,
    linkedPR: target.workspaceIdentityState.linkedPR,
    linkedWorkItem: target.sourceContextState.linkedWorkItem,
    name: target.sourceContextState.name,
    onCreated: target.composerTargetStore.onCreated,
    parentBranchPrefill: target.workspaceIdentityState.parentBranchPrefill,
    parentWorktreeId: target.workspaceIdentityState.parentWorktreeId,
    parsedLinkedIssueNumber: target.derivedComposerState.parsedLinkedIssueNumber,
    repoId: target.initialTargetState.repoId,
    requiresExplicitSetupChoice: target.derivedComposerState.requiresExplicitSetupChoice,
    resolvePendingSmartGitHubSubmit:
      external.githubSubmitResolution.resolvePendingSmartGitHubSubmit,
    selectedRepo: target.runtimeTargetSelection.selectedRepo,
    selectedRepoRequiresConnection: target.runtimeTargetSelection.selectedRepoRequiresConnection,
    selectedTargetNeedsVisibleHost: target.runtimeTargetSelection.selectedTargetNeedsVisibleHost,
    selectedWorkspaceTarget: target.runtimeTargetSelection.selectedWorkspaceTarget,
    revealSetupChoice: target.asyncComposerState.revealSetupChoice,
    setCreateError: target.asyncComposerState.setCreateError,
    setCreating: target.asyncComposerState.setCreating,
    setupDecision: target.asyncComposerState.setupDecision,
    showProjectRequiredError: source.branchStartPointActions.showProjectRequiredError,
    smartSourceSelectionRef: target.asyncComposerState.smartSourceSelectionRef,
    sourceIntentBlocksCreate: target.workspaceIdentityState.sourceIntentBlocksCreate,
    sparseError: target.derivedComposerState.sparseError,
    submitFolderTarget: folderSubmitOrchestration.submitFolderTarget,
    taskSourceContext: target.sourceContextState.taskSourceContext,
    telemetrySource: target.composerTargetStore.telemetrySource
  })
  return {
    folderSubmitOrchestration,
    multipleCreateReset,
    quickSubmitSourcePreparation,
    quickSubmitPreparation,
    quickCreationExecution,
    quickSubmitAction
  }
}
