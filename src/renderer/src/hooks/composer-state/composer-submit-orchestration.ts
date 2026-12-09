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
import { useQuickMainCheckoutExecution } from './submission/quick-main-checkout-execution'
import { canStartInMainCheckout } from '@/lib/workspace/creation/main-checkout/start-in-main-checkout'

export function useComposerSubmitOrchestration(
  target: ComposerTargetState,
  external: ComposerExternalSyncState,
  source: ComposerSourceState
): ComposerSubmitState {
  const startsInMainCheckout =
    target.asyncComposerState.startIn === 'main-checkout' &&
    canStartInMainCheckout({
      selectedRepoIsGit: target.runtimeTargetSelection.selectedRepoIsGit,
      isProjectGroupTarget: target.runtimeTargetSelection.isProjectGroupTarget,
      ephemeralVmRecipeId: target.runtimeTargetSelection.ephemeralVmsEnabled
        ? target.runtimeTargetSelection.selectedEphemeralVmRecipeId
        : null,
      repoTargetKind: target.runtimeTargetSelection.selectedRepoTarget?.kind
    })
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
    // Why: setup never runs on this path, so the policy must not prompt.
    setupPolicy: startsInMainCheckout ? 'run-by-default' : target.derivedComposerState.setupPolicy,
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
  const mainCheckoutExecution = useQuickMainCheckoutExecution({
    clearNewWorkspaceDraft: target.composerTargetStore.clearNewWorkspaceDraft,
    createMultiple: target.asyncComposerState.createMultiple,
    executeQuickCreation: quickCreationExecution.executeQuickCreation,
    isSubmissionCancelled: target.composerTargetStore.isSubmissionCancelled,
    onCreated: target.composerTargetStore.onCreated,
    persistDraft: target.composerTargetStore.persistDraft,
    prepareQuickSubmit: quickSubmitPreparation.prepareQuickSubmit,
    resetForNextCreate: multipleCreateReset.resetForNextCreate,
    selectedRepo: target.runtimeTargetSelection.selectedRepo,
    selectedRepoExecutionHostId: target.runtimeTargetSelection.selectedRepoExecutionHostId,
    selectedWorkspaceTarget: target.runtimeTargetSelection.selectedWorkspaceTarget
  })
  const quickSubmitAction = useQuickSubmitAction({
    effectiveLinkedPR: target.derivedComposerState.effectiveLinkedPR,
    executeQuickCreation: startsInMainCheckout
      ? mainCheckoutExecution.executeMainCheckoutStart
      : quickCreationExecution.executeQuickCreation,
    fallbackCreatureName: target.derivedComposerState.fallbackCreatureName,
    isProjectGroupTarget: target.runtimeTargetSelection.isProjectGroupTarget,
    isSubmissionCancelled: target.composerTargetStore.isSubmissionCancelled,
    linkedPR: target.workspaceIdentityState.linkedPR,
    linkedWorkItem: target.sourceContextState.linkedWorkItem,
    name: target.sourceContextState.name,
    onCreated: target.composerTargetStore.onCreated,
    parsedLinkedIssueNumber: target.derivedComposerState.parsedLinkedIssueNumber,
    repoId: target.initialTargetState.repoId,
    // Why: setup choice and sparse checkout only apply to a new worktree.
    requiresExplicitSetupChoice:
      !startsInMainCheckout && target.derivedComposerState.requiresExplicitSetupChoice,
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
    sourceIntentBlocksCreate: target.workspaceIdentityState.sourceIntentBlocksCreate,
    sparseError: startsInMainCheckout ? null : target.derivedComposerState.sparseError,
    startsInMainCheckout,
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
