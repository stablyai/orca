import { useEffect } from 'react'
import { refreshGitBashBeforeCreate } from '@/lib/workspace/creation/setup/refresh-git-bash-before-create'
import {
  useClientHookSettingsSupport,
  useFolderSetupSupport
} from '@/lib/workspace/creation/setup/folder-setup-support'
import { preloadWorktreeCreationExecute } from '@/lib/workspace/creation/worktree-creation-flow'
import { useComposerAsyncState } from './async-composer-state'
import { resolveComposerAgentRows } from './card-projection/composer-agent-rows-target'
import { useComposerNavigationActions } from './card-projection/composer-navigation-actions'
import { useDerivedComposerState } from './derived-composer-state'
import { useGitHubProviderSelection } from './linked-work-items/github-provider-selection'
import { useGitHubSourceApplication } from './linked-work-items/github-source-application'
import { useGitHubSubmitResolution } from './linked-work-items/github-submit-resolution'
import { useGitLabProviderSelection } from './linked-work-items/gitlab-provider-selection'
import { useIssueSourceActions } from './linked-work-items/issue-source-actions'
import { useSourcePrefetchEffects } from './linked-work-items/source-prefetch-effects'
import { useComposerSourceContextState } from './linked-work-items/source-context-state'
import { useSourceIdentityActions } from './linked-work-items/source-identity-actions'
import { useFolderSubmitOrchestration } from './submission/folder-submit-orchestration'
import { useMultipleCreateReset } from './submission/multiple-create-reset'
import { useQuickCreationExecution } from './submission/quick-creation-execution'
import { useQuickSubmitAction } from './submission/quick-submit-action'
import { useQuickSubmitPreparation } from './submission/quick-submit-preparation'
import { useQuickSubmitSourcePreparation } from './submission/quick-submit-source-preparation'
import { useWorkspaceIdentityState } from './workspace-identity/workspace-identity-state'
import { useProjectGroupSetup } from './workspace-setup/use-project-group-setup'
import { useSetupAgentStartupPolicy } from './workspace-setup/use-setup-agent-startup-policy'
import { useSetupScript } from './workspace-setup/use-setup-script'
import { useBranchStartPointActions } from './workspace-start-point/branch-start-point-actions'
import { useWorkItemSourceActions } from './workspace-start-point/work-item-source-actions'
import {
  type ComposerStateInput,
  useComposerTargetStore
} from './workspace-target/composer-target-store'
import { useComposerInitialTargetState } from './workspace-target/initial-target-state'
import { useProjectTargetActions } from './workspace-target/project-target-actions'
import { useRepoSelectionDefaults } from './workspace-target/repo-selection-defaults'
import { useComposerRuntimeTargetSelection } from './workspace-target/runtime-target-selection'
import { useTargetChangeActions } from './workspace-target/target-change-actions'
import { useDisabledAgents } from './workspace-target/use-disabled-agents'
import { useSelectedRepoAgents } from './workspace-target/use-selected-repo-agents'
import { useSelectedRepoSlug } from './workspace-target/use-selected-repo-slug'
import { useSparseCheckout } from './workspace-target/use-sparse-checkout'
import { useSshConnectActions } from './workspace-target/use-ssh-connect-actions'
import type { ComposerGroups } from './composer-groups'

// Top-level so React Compiler compiles the hook without dynamic-import bailouts.
const preloadComposerSubmitPipeline = (): void => {
  preloadWorktreeCreationExecute()
  void import('./submission/quick-startup-plan').catch(() => undefined)
  void import('@/lib/workspace/creation/folder/folder-workspace-composer-submit').catch(
    () => undefined
  )
  void import('@/lib/workspace/creation/setup/workspace-setup-trust').catch(() => undefined)
}

export function useComposerGroups(options: ComposerStateInput): ComposerGroups {
  useEffect(refreshGitBashBeforeCreate, [])
  const composerTargetStore = useComposerTargetStore(options)
  const initialTargetState = useComposerInitialTargetState({ composerTargetStore })
  const runtimeTargetSelection = useComposerRuntimeTargetSelection({
    composerTargetStore,
    initialTargetState
  })
  const sourceContextState = useComposerSourceContextState({
    composerTargetStore,
    initialTargetState,
    runtimeTargetSelection
  })
  const workspaceIdentityState = useWorkspaceIdentityState({
    composerTargetStore,
    initialTargetState,
    runtimeTargetSelection,
    sourceContextState
  })
  const agentRows = resolveComposerAgentRows({ initialTargetState, runtimeTargetSelection })
  // Stays before the slug, presets and agent detection: this sends a paired server its first request.
  const disabledTuiAgents = useDisabledAgents(
    agentRows?.target.workspace ?? { kind: 'floating' },
    composerTargetStore.settings
  )
  const asyncComposerState = useComposerAsyncState({
    composerTargetStore,
    initialTargetState,
    runtimeTargetSelection,
    sourceContextState
  })
  const setupAgentStartupPolicy = useSetupAgentStartupPolicy({
    repoId: runtimeTargetSelection.repoId,
    selectedRepo: runtimeTargetSelection.selectedRepo
  })
  const selectedRepoSlug = useSelectedRepoSlug({
    repoId: runtimeTargetSelection.repoId,
    selectedRepo: runtimeTargetSelection.selectedRepo,
    isGit: runtimeTargetSelection.selectedRepoIsGit,
    target: runtimeTargetSelection.selectedRepoTarget
  })
  const {
    initialChoices,
    initialProjectGroupId,
    initialRepoId,
    initialWorkspaceTarget,
    preparingWorkspace
  } = composerTargetStore
  const { selectedProjectGroup } = initialTargetState
  // Both can ask a server, so they stay before the retired names, presets and agents.
  const groupSetup = useProjectGroupSetup(
    runtimeTargetSelection.isProjectGroupTarget ? selectedProjectGroup : null,
    selectedProjectGroup?.id === initialProjectGroupId ? initialChoices?.setupDecision : undefined,
    preparingWorkspace
  )
  const setupSupport = useFolderSetupSupport(runtimeTargetSelection.selectedRepo)
  const clientSettingsSupport = useClientHookSettingsSupport(runtimeTargetSelection.selectedRepo)
  const derivedComposerState = useDerivedComposerState({
    composerTargetStore,
    runtimeTargetSelection,
    sourceContextState,
    workspaceIdentityState,
    selectedRepoSlug
  })
  useRepoSelectionDefaults({
    composerTargetStore,
    initialTargetState,
    runtimeTargetSelection,
    sourceContextState
  })
  const sparseCheckout = useSparseCheckout({
    initial: options.initialChoices?.sparse,
    isRestoredTarget: runtimeTargetSelection.isRestoredTarget,
    enabled: preparingWorkspace,
    repoId: runtimeTargetSelection.repoId,
    executionHostId: runtimeTargetSelection.selectedRepoExecutionHostId,
    connectionId: runtimeTargetSelection.selectedRepo?.connectionId,
    isGit: runtimeTargetSelection.selectedRepoIsGit
  })
  const detectedAgentIds = useSelectedRepoAgents({
    connectionId: runtimeTargetSelection.selectedRepoConnectionId,
    sshStatus: runtimeTargetSelection.selectedRepoSshStatus,
    runtimeEnvironmentId: runtimeTargetSelection.selectedRepoRuntimeEnvironmentId?.trim() || null,
    disabledTuiAgents
  })
  const setupScript = useSetupScript({
    repoId: runtimeTargetSelection.repoId,
    selectedRepo: runtimeTargetSelection.selectedRepo,
    executionHostId: runtimeTargetSelection.selectedRepoExecutionHostId,
    runtimeEnvironmentId: runtimeTargetSelection.selectedRepoRuntimeEnvironmentId,
    support: setupSupport,
    clientSettingsSupport,
    enabled: preparingWorkspace,
    // A project group keeps its own answer.
    initialChoice:
      initialRepoId && !initialProjectGroupId && initialChoices?.setupDecision
        ? {
            repoId: initialRepoId,
            hostId: initialWorkspaceTarget?.hostId ?? null,
            decision: initialChoices.setupDecision
          }
        : null,
    isRestoredTarget: runtimeTargetSelection.isRestoredTarget,
    keepsChoice: composerTargetStore.keepsSetupChoice
  })
  const sshConnectActions = useSshConnectActions({
    repoId: runtimeTargetSelection.repoId,
    executionHostId: runtimeTargetSelection.selectedRepoExecutionHostId,
    connectionId: runtimeTargetSelection.selectedRepoConnectionId,
    projectGroupConnectionId: runtimeTargetSelection.folderTargetConnectionId
  })
  useSourcePrefetchEffects({
    composerTargetStore,
    runtimeTargetSelection,
    workspaceIdentityState
  })
  const githubSourceApplication = useGitHubSourceApplication({
    sourceContextState,
    workspaceIdentityState,
    asyncComposerState
  })
  const githubSubmitResolution = useGitHubSubmitResolution({
    runtimeTargetSelection,
    sourceContextState,
    workspaceIdentityState,
    asyncComposerState
  })
  const sourceIdentityActions = useSourceIdentityActions({
    sourceContextState,
    workspaceIdentityState,
    asyncComposerState
  })
  const targetChangeActions = useTargetChangeActions({
    composerTargetStore,
    initialTargetState,
    runtimeTargetSelection,
    sourceContextState,
    workspaceIdentityState,
    asyncComposerState,
    sparseCheckout
  })
  const projectTargetActions = useProjectTargetActions({
    composerTargetStore,
    initialTargetState,
    runtimeTargetSelection,
    sourceContextState,
    workspaceIdentityState,
    asyncComposerState,
    sparseCheckout,
    targetChangeActions
  })
  const branchStartPointActions = useBranchStartPointActions({
    initialTargetState,
    runtimeTargetSelection,
    sourceContextState,
    workspaceIdentityState,
    asyncComposerState,
    targetChangeActions
  })
  const githubProviderSelection = useGitHubProviderSelection({
    composerTargetStore,
    runtimeTargetSelection,
    sourceContextState,
    workspaceIdentityState,
    asyncComposerState,
    githubSourceApplication,
    branchStartPointActions
  })
  const gitlabProviderSelection = useGitLabProviderSelection({
    composerTargetStore,
    runtimeTargetSelection,
    sourceContextState,
    workspaceIdentityState,
    asyncComposerState,
    sourceIdentityActions,
    branchStartPointActions
  })
  const workItemSourceActions = useWorkItemSourceActions({
    runtimeTargetSelection,
    sourceContextState,
    workspaceIdentityState,
    asyncComposerState
  })
  const issueSourceActions = useIssueSourceActions({
    runtimeTargetSelection,
    sourceContextState,
    workspaceIdentityState,
    asyncComposerState
  })
  const composerNavigationActions = useComposerNavigationActions({
    composerTargetStore,
    initialTargetState,
    runtimeTargetSelection,
    sourceContextState,
    workspaceIdentityState,
    asyncComposerState
  })
  // Warm the create pipeline while the composer is open so Create starts without a chunk load.
  useEffect(preloadComposerSubmitPipeline, [])
  const folderSubmitOrchestration = useFolderSubmitOrchestration({
    composerTargetStore,
    initialTargetState,
    runtimeTargetSelection,
    sourceContextState,
    disabledTuiAgents,
    asyncComposerState,
    groupSetup,
    githubSubmitResolution,
    composerNavigationActions
  })
  const multipleCreateReset = useMultipleCreateReset({
    sourceContextState,
    asyncComposerState,
    issueSourceActions
  })
  const quickSubmitSourcePreparation = useQuickSubmitSourcePreparation({
    sourceContextState,
    workspaceIdentityState,
    disabledTuiAgents,
    asyncComposerState,
    derivedComposerState
  })
  const quickSubmitPreparation = useQuickSubmitPreparation({
    composerTargetStore,
    runtimeTargetSelection,
    sourceContextState,
    workspaceIdentityState,
    asyncComposerState,
    setupScript,
    quickSubmitSourcePreparation
  })
  const quickCreationExecution = useQuickCreationExecution({
    composerTargetStore,
    initialTargetState,
    runtimeTargetSelection,
    sourceContextState,
    workspaceIdentityState,
    asyncComposerState,
    setupAgentStartupPolicy,
    setupScript,
    sparseCheckout,
    multipleCreateReset,
    quickSubmitPreparation
  })
  const quickSubmitAction = useQuickSubmitAction({
    composerTargetStore,
    runtimeTargetSelection,
    sourceContextState,
    workspaceIdentityState,
    asyncComposerState,
    derivedComposerState,
    setupScript,
    sparseCheckout,
    githubSubmitResolution,
    branchStartPointActions,
    folderSubmitOrchestration,
    quickCreationExecution
  })
  return {
    composerTargetStore,
    initialTargetState,
    runtimeTargetSelection,
    sourceContextState,
    workspaceIdentityState,
    disabledTuiAgents,
    asyncComposerState,
    setupAgentStartupPolicy,
    selectedRepoSlug,
    groupSetup,
    derivedComposerState,
    sparseCheckout,
    detectedAgentIds,
    setupScript,
    sshConnectActions,
    githubSourceApplication,
    githubSubmitResolution,
    sourceIdentityActions,
    targetChangeActions,
    projectTargetActions,
    branchStartPointActions,
    githubProviderSelection,
    gitlabProviderSelection,
    workItemSourceActions,
    issueSourceActions,
    composerNavigationActions,
    folderSubmitOrchestration,
    multipleCreateReset,
    quickSubmitSourcePreparation,
    quickSubmitPreparation,
    quickCreationExecution,
    quickSubmitAction
  }
}
