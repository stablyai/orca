import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { ChatAgentId } from '../../../../../shared/agent-launch/custom-acp/custom-acp-agent'
import type { QuickSubmitOptions } from './quick-creation-request'
import type { GitPushTarget } from '../../../../../shared/worktree/types'
import type { SetupDecision } from '../../../../../shared/worktree/create-types'
import type { WorkspaceIntentName } from '../../../../../shared/workspace/naming/workspace-name'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import type { ComposerCreateHandoff } from '@/lib/workspace/creation/composer-create-handoff'
import type { PendingSmartGitHubSubmitResolution } from '../linked-work-items/source-selection-decisions'

type SmartCreateNames = {
  workspaceName: string
  displayName: string | undefined
}

export type QuickSubmitSource = {
  submitLinkedWorkItem: LinkedWorkItemSummary | null
  agent: ChatAgentId | null
  submitLinkedIssueNumber: number | null
  submitLinkedPR: number | null
  submitTitleName: WorkspaceIntentName | null
  nameIsAutoManaged: boolean
  smartGitHubCreateNames: SmartCreateNames
  workspaceName: string
  nameWasGenerated: boolean
  smartSubmitBaseBranch: string | undefined
  submitCompareBaseRef: string | undefined
  submitPushTarget: GitPushTarget | undefined
  submitBranchNameOverride: string | undefined
}

export type PreparedQuickSubmit = QuickSubmitSource & {
  branchIntent?: WorktreeCreationRequest['branchIntent']
  effectiveSetupDecision: SetupDecision
  hookPreparation: WorktreeCreationRequest['hookPreparation']
  linkedLinearIssue: string | undefined
  linkedLinearIssueWorkspaceId: string | undefined
  linkedLinearIssueOrganizationUrlKey: string | undefined
  effectiveBranchNameOverride: string | undefined
  submitBaseBranch: string | undefined
  createDisplayName: string | undefined
  pendingFirstAgentMessageRename: boolean
  trimmedNote: string
}

export type ComposerSubmitModel = {
  executeQuickCreation: (
    resolution: PendingSmartGitHubSubmitResolution,
    requestedAgent: ChatAgentId | null,
    workspaceNameSeed: string,
    workspaceRunContext: WorktreeCreationRequest['workspaceRunContext'],
    repoId: string,
    options?: QuickSubmitOptions,
    handoff?: ComposerCreateHandoff,
    memberDraft?: Pick<WorktreeCreationRequest, 'memberBaseBranches' | 'selectedGitMemberIds'>
  ) => Promise<void>
  prepareQuickSubmit: (
    resolution: PendingSmartGitHubSubmitResolution,
    requestedAgent: ChatAgentId | null,
    workspaceNameSeed: string
  ) => Promise<PreparedQuickSubmit | null>
  prepareQuickSubmitSource: (
    resolution: PendingSmartGitHubSubmitResolution,
    requestedAgent: ChatAgentId | null,
    workspaceNameSeed: string
  ) => QuickSubmitSource | null
  resetForNextCreate: () => void
  submitQuick: (agent: ChatAgentId | null, options?: QuickSubmitOptions) => Promise<void>
  submitFolderTarget: (
    requestedAgent: TuiAgent | null,
    options?: QuickSubmitOptions
  ) => Promise<void>
}
