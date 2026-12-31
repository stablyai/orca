import type { useComposerAsyncState } from './async-composer-state'
import type { useComposerNavigationActions } from './card-projection/composer-navigation-actions'
import type { useDerivedComposerState } from './derived-composer-state'
import type { useGitHubProviderSelection } from './linked-work-items/github-provider-selection'
import type { useGitHubSourceApplication } from './linked-work-items/github-source-application'
import type { useGitHubSubmitResolution } from './linked-work-items/github-submit-resolution'
import type { useGitLabProviderSelection } from './linked-work-items/gitlab-provider-selection'
import type { useIssueSourceActions } from './linked-work-items/issue-source-actions'
import type { useComposerSourceContextState } from './linked-work-items/source-context-state'
import type { useSourceIdentityActions } from './linked-work-items/source-identity-actions'
import type { useFolderSubmitOrchestration } from './submission/folder-submit-orchestration'
import type { useMultipleCreateReset } from './submission/multiple-create-reset'
import type { useQuickCreationExecution } from './submission/quick-creation-execution'
import type { useQuickSubmitAction } from './submission/quick-submit-action'
import type { useQuickSubmitPreparation } from './submission/quick-submit-preparation'
import type { useQuickSubmitSourcePreparation } from './submission/quick-submit-source-preparation'
import type { useWorkspaceIdentityState } from './workspace-identity/workspace-identity-state'
import type { useProjectGroupSetup } from './workspace-setup/use-project-group-setup'
import type { useSetupAgentStartupPolicy } from './workspace-setup/use-setup-agent-startup-policy'
import type { useSetupScript } from './workspace-setup/use-setup-script'
import type { useBranchStartPointActions } from './workspace-start-point/branch-start-point-actions'
import type { useWorkItemSourceActions } from './workspace-start-point/work-item-source-actions'
import type { useComposerTargetStore } from './workspace-target/composer-target-store'
import type { useComposerInitialTargetState } from './workspace-target/initial-target-state'
import type { useProjectTargetActions } from './workspace-target/project-target-actions'
import type { useComposerRuntimeTargetSelection } from './workspace-target/runtime-target-selection'
import type { useTargetChangeActions } from './workspace-target/target-change-actions'
import type { useDisabledAgents } from './workspace-target/use-disabled-agents'
import type { useSelectedRepoAgents } from './workspace-target/use-selected-repo-agents'
import type { useSelectedRepoSlug } from './workspace-target/use-selected-repo-slug'
import type { useSparseCheckout } from './workspace-target/use-sparse-checkout'
import type { useSshConnectActions } from './workspace-target/use-ssh-connect-actions'

/** Everything the composer hooks share, one named group per hook; each hook picks the groups it reads. */
export type ComposerGroups = {
  composerTargetStore: ReturnType<typeof useComposerTargetStore>
  initialTargetState: ReturnType<typeof useComposerInitialTargetState>
  runtimeTargetSelection: ReturnType<typeof useComposerRuntimeTargetSelection>
  sourceContextState: ReturnType<typeof useComposerSourceContextState>
  workspaceIdentityState: ReturnType<typeof useWorkspaceIdentityState>
  disabledTuiAgents: ReturnType<typeof useDisabledAgents>
  asyncComposerState: ReturnType<typeof useComposerAsyncState>
  setupAgentStartupPolicy: ReturnType<typeof useSetupAgentStartupPolicy>
  selectedRepoSlug: ReturnType<typeof useSelectedRepoSlug>
  groupSetup: ReturnType<typeof useProjectGroupSetup>
  derivedComposerState: ReturnType<typeof useDerivedComposerState>
  sparseCheckout: ReturnType<typeof useSparseCheckout>
  detectedAgentIds: ReturnType<typeof useSelectedRepoAgents>
  setupScript: ReturnType<typeof useSetupScript>
  sshConnectActions: ReturnType<typeof useSshConnectActions>
  githubSourceApplication: ReturnType<typeof useGitHubSourceApplication>
  githubSubmitResolution: ReturnType<typeof useGitHubSubmitResolution>
  sourceIdentityActions: ReturnType<typeof useSourceIdentityActions>
  targetChangeActions: ReturnType<typeof useTargetChangeActions>
  projectTargetActions: ReturnType<typeof useProjectTargetActions>
  branchStartPointActions: ReturnType<typeof useBranchStartPointActions>
  githubProviderSelection: ReturnType<typeof useGitHubProviderSelection>
  gitlabProviderSelection: ReturnType<typeof useGitLabProviderSelection>
  workItemSourceActions: ReturnType<typeof useWorkItemSourceActions>
  issueSourceActions: ReturnType<typeof useIssueSourceActions>
  composerNavigationActions: ReturnType<typeof useComposerNavigationActions>
  folderSubmitOrchestration: ReturnType<typeof useFolderSubmitOrchestration>
  multipleCreateReset: ReturnType<typeof useMultipleCreateReset>
  quickSubmitSourcePreparation: ReturnType<typeof useQuickSubmitSourcePreparation>
  quickSubmitPreparation: ReturnType<typeof useQuickSubmitPreparation>
  quickCreationExecution: ReturnType<typeof useQuickCreationExecution>
  quickSubmitAction: ReturnType<typeof useQuickSubmitAction>
}
