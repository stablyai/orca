import { useEffect } from 'react'
import { refreshGitBashBeforeCreate } from '@/lib/workspace/creation/setup/refresh-git-bash-before-create'
import type { ComposerTargetState } from './composer-target-state-contract'

import {
  type ComposerStateInput,
  useComposerTargetStore
} from './workspace-target/composer-target-store'
import { useComposerInitialTargetState } from './workspace-target/initial-target-state'
import { useComposerRuntimeTargetSelection } from './workspace-target/runtime-target-selection'
import { useComposerSourceContextState } from './linked-work-items/source-context-state'
import { useWorkspaceIdentityState } from './workspace-identity/workspace-identity-state'
import { useComposerAsyncState } from './async-composer-state'
import { useComposerProviderRuntimeSync } from './workspace-setup/provider-runtime-sync'
import { useDerivedComposerState } from './derived-composer-state'
import { useDraftTargetSync } from './workspace-target/draft-target-sync'
import { needsVisibleRunTargetHost } from '@/lib/workspace/creation/run-target-host-visibility'
import { resolveComposerAgentRows } from './card-projection/composer-agent-rows-target'

export function useComposerTargetState(options: ComposerStateInput): ComposerTargetState {
  useEffect(refreshGitBashBeforeCreate, [])
  const composerTargetStore = useComposerTargetStore(options)
  const initialTargetSeedState = useComposerInitialTargetState({
    actionableHostIds: composerTargetStore.actionableHostIds,
    activeWorkspaceExecutionHostId: composerTargetStore.activeWorkspaceExecutionHostId,
    defaultWorktreeHostId: composerTargetStore.defaultWorktreeHostId,
    eligibleRepos: composerTargetStore.eligibleRepos,
    initialProjectGroupId: composerTargetStore.initialProjectGroupId,
    initialRepoId: composerTargetStore.initialRepoId,
    initialTaskSourceContext: composerTargetStore.initialTaskSourceContext,
    initialWorkspaceTarget: composerTargetStore.initialWorkspaceTarget,
    initialWorkspaceStatus: composerTargetStore.initialWorkspaceStatus,
    newWorkspaceDraft: composerTargetStore.newWorkspaceDraft,
    persistDraft: composerTargetStore.persistDraft,
    projectGroups: composerTargetStore.projectGroups,
    projectHostSetups: composerTargetStore.projectHostSetups,
    projects: composerTargetStore.projects,
    repoIdOverride: composerTargetStore.repoIdOverride,
    seedActiveRepoId: composerTargetStore.seedActiveRepoId,
    workspaceHostScope: composerTargetStore.workspaceHostScope,
    workspaceStatuses: composerTargetStore.workspaceStatuses
  })
  const runtimeTargetSelection = useComposerRuntimeTargetSelection({
    actionableHostIds: composerTargetStore.actionableHostIds,
    activeRepoId: composerTargetStore.activeRepoId,
    defaultWorktreeHostId: composerTargetStore.defaultWorktreeHostId,
    eligibleRepos: composerTargetStore.eligibleRepos,
    hostOptions: composerTargetStore.hostOptions,
    initialEphemeralVmRecipeId: composerTargetStore.initialEphemeralVmRecipeId,
    pendingInitialWorkspaceTarget: initialTargetSeedState.pendingInitialWorkspaceTarget,
    projectGroups: composerTargetStore.projectGroups,
    projectHostSetups: composerTargetStore.projectHostSetups,
    projects: composerTargetStore.projects,
    repoId: initialTargetSeedState.repoId,
    repos: composerTargetStore.repos,
    selectedProjectGroup: initialTargetSeedState.selectedProjectGroup,
    selectedProjectHostSetupOverrideId: initialTargetSeedState.selectedProjectHostSetupOverrideId,
    selectedProjectHostSetupOverrideHostId:
      initialTargetSeedState.selectedProjectHostSetupOverrideHostId,
    settings: composerTargetStore.settings,
    sshConnectionStates: composerTargetStore.sshConnectionStates,
    workspaceHostScope: composerTargetStore.workspaceHostScope,
    worktreesByRepo: composerTargetStore.worktreesByRepo
  })
  const initialTargetState = {
    ...initialTargetSeedState,
    repoId: runtimeTargetSelection.resolvedRepoId
  }
  const sourceContextState = useComposerSourceContextState({
    folderSourceRepos: runtimeTargetSelection.folderSourceRepos,
    initialLinkedWorkItem: composerTargetStore.initialLinkedWorkItem,
    initialName: composerTargetStore.initialName,
    initialPrompt: composerTargetStore.initialPrompt,
    initialNote: composerTargetStore.initialNote,
    initialTaskSourceContext: composerTargetStore.initialTaskSourceContext,
    isProjectGroupTarget: runtimeTargetSelection.isProjectGroupTarget,
    newWorkspaceDraft: composerTargetStore.newWorkspaceDraft,
    persistDraft: composerTargetStore.persistDraft,
    onRepoIdOverrideChange: composerTargetStore.onRepoIdOverrideChange,
    projects: composerTargetStore.projects,
    repoId: initialTargetState.repoId,
    selectedProjectGroup: initialTargetState.selectedProjectGroup,
    selectedProjectHostSetupId: runtimeTargetSelection.selectedProjectHostSetupId,
    selectedProjectId: runtimeTargetSelection.selectedProjectId,
    selectedRepo: runtimeTargetSelection.selectedRepo,
    selectedRepoIsGit: runtimeTargetSelection.selectedRepoIsGit,
    setInternalRepoId: initialTargetState.setInternalRepoId,
    setPendingInitialWorkspaceTarget: initialTargetState.setPendingInitialWorkspaceTarget,
    selectedWorkspaceTarget: runtimeTargetSelection.selectedWorkspaceTarget
  })
  const workspaceIdentityState = useWorkspaceIdentityState({
    agentLaunchWorkspace: resolveComposerAgentRows({
      ...runtimeTargetSelection,
      selectedProjectGroup: initialTargetState.selectedProjectGroup
    })?.target.workspace,
    initialBaseBranch: composerTargetStore.initialBaseBranch,
    initialBaseBranchStartPoint: composerTargetStore.initialBaseBranchStartPoint,
    initialParentWorktreeId: composerTargetStore.initialParentWorktreeId,
    initialLinearBranchName: sourceContextState.initialLinearBranchName,
    initialLinkedWorkItem: composerTargetStore.initialLinkedWorkItem,
    initialRepoId: composerTargetStore.initialRepoId,
    initialWorkspaceTarget: composerTargetStore.initialWorkspaceTarget,
    linkedWorkItem: sourceContextState.linkedWorkItem,
    linkedWorkItemSeedIdentity: sourceContextState.linkedWorkItemSeedIdentity,
    name: sourceContextState.name,
    newWorkspaceDraft: composerTargetStore.newWorkspaceDraft,
    persistDraft: composerTargetStore.persistDraft,
    selectedEphemeralVmRecipeId: runtimeTargetSelection.selectedEphemeralVmRecipeId,
    selectedRepo: runtimeTargetSelection.selectedRepo,
    selectedRepoConnectionId: runtimeTargetSelection.selectedRepoConnectionId,
    selectedRepoRuntimeEnvironmentId: runtimeTargetSelection.selectedRepoRuntimeEnvironmentId,
    settings: composerTargetStore.settings
  })
  const asyncComposerState = useComposerAsyncState({
    agentPrompt: sourceContextState.agentPrompt,
    connectionId: workspaceIdentityState.connectionId,
    draftLinkedWorkItemSeed: sourceContextState.draftLinkedWorkItemSeed,
    enableIssueAutomation: composerTargetStore.enableIssueAutomation,
    initialGitHubWorkItem: composerTargetStore.initialGitHubWorkItem,
    initialGitLabWorkItem: composerTargetStore.initialGitLabWorkItem,
    initialLinkedWorkItemSeed: sourceContextState.initialLinkedWorkItemSeed,
    initialName: composerTargetStore.initialName,
    initialRepoId: composerTargetStore.initialRepoId,
    name: sourceContextState.name,
    newWorkspaceDraft: composerTargetStore.newWorkspaceDraft,
    note: sourceContextState.note,
    persistDraft: composerTargetStore.persistDraft,
    selectedRepo: runtimeTargetSelection.selectedRepo,
    selectedRepoConnectionId: runtimeTargetSelection.selectedRepoConnectionId,
    selectedRepoHookContextKey: runtimeTargetSelection.selectedRepoHookContextKey,
    selectedRepoIsGit: runtimeTargetSelection.selectedRepoIsGit,
    setName: sourceContextState.setName
  })
  const providerRuntimeSync = useComposerProviderRuntimeSync({
    promptCaretFrameRef: asyncComposerState.promptCaretFrameRef,
    repoId: initialTargetState.repoId,
    selectedRepo: runtimeTargetSelection.selectedRepo,
    selectedRepoExecutionHostId: runtimeTargetSelection.selectedRepoExecutionHostId,
    selectedRepoHookContextKey: runtimeTargetSelection.selectedRepoHookContextKey,
    selectedRepoIsGit: runtimeTargetSelection.selectedRepoIsGit,
    selectedRepoPath: asyncComposerState.selectedRepoPath,
    selectedRepoTarget: runtimeTargetSelection.selectedRepoTarget,
    setCheckedHooksContextKey: asyncComposerState.setCheckedHooksContextKey,
    setSelectedRepoSlug: asyncComposerState.setSelectedRepoSlug,
    setSetupAgentStartupPolicy: asyncComposerState.setSetupAgentStartupPolicy,
    setYamlHooks: asyncComposerState.setYamlHooks,
    setupAgentStartupPolicyDraftRef: asyncComposerState.setupAgentStartupPolicyDraftRef,
    setupAgentStartupPolicyRef: asyncComposerState.setupAgentStartupPolicyRef,
    setupAgentStartupPolicySaveRef: asyncComposerState.setupAgentStartupPolicySaveRef,
    updateRepo: composerTargetStore.updateRepo
  })
  const derivedComposerState = useDerivedComposerState({
    selectedProjectGroup: initialTargetState.selectedProjectGroup,
    isProjectGroupTarget: runtimeTargetSelection.isProjectGroupTarget,
    agentPrompt: sourceContextState.agentPrompt,
    checkedHooksContextKey: asyncComposerState.checkedHooksContextKey,
    enableIssueAutomation: composerTargetStore.enableIssueAutomation,
    hasLoadedIssueCommand: asyncComposerState.hasLoadedIssueCommand,
    issueCommandTemplate: asyncComposerState.issueCommandTemplate,
    linkDebouncedQuery: asyncComposerState.linkDebouncedQuery,
    linkDirectItem: asyncComposerState.linkDirectItem,
    linkItems: asyncComposerState.linkItems,
    linkedGitLabMR: workspaceIdentityState.linkedGitLabMR,
    linkedIssue: workspaceIdentityState.linkedIssue,
    linkedPR: workspaceIdentityState.linkedPR,
    linkedWorkItem: sourceContextState.linkedWorkItem,
    name: sourceContextState.name,
    repoId: initialTargetState.repoId,
    selectedRepo: runtimeTargetSelection.selectedRepo,
    selectedRepoHookContextKey: runtimeTargetSelection.selectedRepoHookContextKey,
    selectedRepoIsGit: runtimeTargetSelection.selectedRepoIsGit,
    selectedRepoSlug: asyncComposerState.selectedRepoSlug,
    setupDecision: asyncComposerState.setupDecision,
    sparseDirectories: asyncComposerState.sparseDirectories,
    sparseEnabled: asyncComposerState.sparseEnabled,
    sparsePresetsByRepo: composerTargetStore.sparsePresetsByRepo,
    sparseSelectedPresetId: asyncComposerState.sparseSelectedPresetId,
    worktreesByRepo: composerTargetStore.worktreesByRepo,
    yamlHooks: asyncComposerState.yamlHooks
  })
  useDraftTargetSync({
    agentPrompt: sourceContextState.agentPrompt,
    attachmentPaths: sourceContextState.attachmentPaths,
    baseBranch: workspaceIdentityState.baseBranch,
    baseBranchNamesWorkspace: workspaceIdentityState.baseBranchNamesWorkspace,
    compareBaseRef: workspaceIdentityState.compareBaseRef,
    eligibleRepos: composerTargetStore.eligibleRepos,
    fetchSparsePresets: composerTargetStore.fetchSparsePresets,
    folderSourceRepos: runtimeTargetSelection.folderSourceRepos,
    isProjectGroupTarget: runtimeTargetSelection.isProjectGroupTarget,
    linkedGitLabIssue: workspaceIdentityState.linkedGitLabIssue,
    linkedGitLabMR: workspaceIdentityState.linkedGitLabMR,
    linkedIssue: workspaceIdentityState.linkedIssue,
    linkedPR: workspaceIdentityState.linkedPR,
    linkedWorkItem: sourceContextState.linkedWorkItem,
    name: sourceContextState.name,
    note: sourceContextState.note,
    persistDraft: composerTargetStore.persistDraft,
    projectHostSetups: composerTargetStore.projectHostSetups,
    repoId: initialTargetState.repoId,
    pendingInitialWorkspaceTarget: initialTargetState.pendingInitialWorkspaceTarget,
    selectedProjectGroup: initialTargetState.selectedProjectGroup,
    selectedRepo: runtimeTargetSelection.selectedRepo,
    selectedRepoIsGit: runtimeTargetSelection.selectedRepoIsGit,
    selectedWorkspaceTarget: runtimeTargetSelection.selectedWorkspaceTarget,
    setNewWorkspaceDraft: composerTargetStore.setNewWorkspaceDraft,
    setRepoId: sourceContextState.setRepoId,
    setSelectedProjectHostSetupOverrideHostId:
      initialTargetState.setSelectedProjectHostSetupOverrideHostId,
    setSelectedProjectHostSetupOverrideId: initialTargetState.setSelectedProjectHostSetupOverrideId,
    sparsePresetsByRepo: composerTargetStore.sparsePresetsByRepo,
    taskSourceContext: sourceContextState.taskSourceContext,
    tuiAgent: workspaceIdentityState.tuiAgent
  })
  return {
    composerTargetStore,
    initialTargetState,
    runtimeTargetSelection: {
      ...runtimeTargetSelection,
      // Keep the active project selected; Create waits for a visible host (#38669).
      selectedTargetNeedsVisibleHost:
        !runtimeTargetSelection.isProjectGroupTarget &&
        needsVisibleRunTargetHost(
          runtimeTargetSelection.selectedWorkspaceTarget,
          composerTargetStore.hostOptions,
          runtimeTargetSelection.selectedEphemeralVmRecipeId
        )
    },
    sourceContextState,
    workspaceIdentityState,
    asyncComposerState,
    providerRuntimeSync,
    derivedComposerState
  }
}
