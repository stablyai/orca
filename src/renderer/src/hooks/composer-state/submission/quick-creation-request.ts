import type { AgentStartedTelemetry } from '@/lib/workspace/creation/worktree-startup-payload'
import type {
  PipelineStartSelection,
  WorkflowWorkspaceStart
} from '../../../../../shared/pipelines/pipeline-contracts'
import { PipelineV2Task } from '../../../../../shared/pipelines/v2/pipeline-v2-contracts'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import type { AgentStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-startup'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import type { GitPushTarget } from '../../../../../shared/worktree/types'
import type { SetupDecision } from '../../../../../shared/worktree/create-types'
import '@/components/sidebar/workspace-creation/folder/folder-workspace-source-repos'
import { toFolderWorkspaceLinkedTask } from '@/components/sidebar/workspace-creation/folder/folder-workspace-source-selection'

export function buildQuickPipelineTask(input: {
  workspaceName: string
  note: string
  prompt: string
  linkedWorkItem: LinkedWorkItemSummary | null
}): string {
  return PipelineV2Task.parse(
    input.prompt ||
      [
        input.workspaceName,
        input.note,
        input.linkedWorkItem ? JSON.stringify(input.linkedWorkItem) : ''
      ]
        .filter(Boolean)
        .join('\n')
  )
}

export function applyPipelineStartup(request: WorktreeCreationRequest): void {
  request.agent = null
  request.agentLaunchRoute = 'terminal-tui'
  request.launchInputs = undefined
  request.legacyLaunchInputs = undefined
  request.startup = undefined
  request.startupPlan = null
  request.creationStartup = undefined
  request.launchDraftPrompt = undefined
  request.quickPrompt = ''
  request.issueCommand = undefined
  if (request.hookPreparation) {
    request.hookPreparation.issueCommand = undefined
  }
  request.setupOnly = true
}

export function bindQuickPipeline(
  request: WorktreeCreationRequest,
  options: QuickSubmitOptions,
  task: Parameters<typeof buildQuickPipelineTask>[0]
): void {
  if (options.workflow) {
    request.pipeline = options.workflow
    applyPipelineStartup(request)
    return
  }
  if (!options.pipeline) {
    return
  }
  const native = 'engineVersion' in options.pipeline
  if (native && !options.pipelineRuntimeId) {
    throw new Error('pipeline_runtime_identity_missing')
  }
  request.pipeline = {
    profile: options.pipeline,
    ...(native ? { expectedRuntimeId: options.pipelineRuntimeId } : {}),
    task: buildQuickPipelineTask({ ...task, ...(native ? { prompt: '' } : {}) })
  }
  applyPipelineStartup(request)
}

export type QuickCreationRequestInput = {
  repoId: string
  ephemeralVmRecipe: WorktreeCreationRequest['ephemeralVmRecipe']
  indeterminateProgress: boolean
  taskSourceContext: TaskSourceContext | null
  linkedWorkItem: LinkedWorkItemSummary | null
  workspaceRunContext: WorktreeCreationRequest['workspaceRunContext']
  workspaceName: string
  nameWasGenerated: boolean
  displayName: string | undefined
  displayNameKind?: 'generated' | 'user'
  selectedRepoIsGit: boolean
  baseBranch: string | undefined
  compareBaseRef: string | undefined
  setupDecision: SetupDecision
  sparseDirectories: string[] | null
  sparsePresetId: string | null
  telemetrySource: WorktreeCreationRequest['telemetrySource']
  linkedIssue: number | null
  linkedPR: number | null
  pushTarget: GitPushTarget | undefined
  agent: TuiAgent | null
  agentLaunchRoute?: WorktreeCreationRequest['agentLaunchRoute']
  launchInputs?: WorktreeCreationRequest['launchInputs']
  legacyLaunchInputs?: WorktreeCreationRequest['legacyLaunchInputs']
  linkedLinearIssue: string | undefined
  linkedLinearIssueWorkspaceId: string | undefined
  linkedLinearIssueOrganizationUrlKey: string | undefined
  branchNameOverride: string | undefined
  branchIntent?: WorktreeCreationRequest['branchIntent']
  parentWorktreeId: string | null
  workspaceStatus: WorktreeCreationRequest['workspaceStatus']
  linkedGitLabMR: number | null
  linkedGitLabIssue: number | null
  includeGitLabLinks: boolean
  startup: WorktreeCreationRequest['startup']
  issueCommand?: WorktreeCreationRequest['issueCommand']
  hookPreparation?: WorktreeCreationRequest['hookPreparation']
  pendingFirstAgentMessageRename: boolean
  note: string
  creationStartup?: WorktreeCreationRequest['creationStartup']
  startupPlan: AgentStartupPlan | null
  quickPrompt: string
  launchDraftPrompt: string | null | undefined
  promptDelivery: 'draft' | 'auto-submit'
  quickTelemetry: AgentStartedTelemetry | null
  suppressTerminalFocusOnCompletion: boolean
  setupOnly: boolean
}

export type QuickSubmitOptions = {
  pipeline?: PipelineStartSelection
  workflow?: WorkflowWorkspaceStart
  reopenComposer?: () => void
  pipelineRuntimeId?: string
  onLegacyPreparationFailure?: (error: unknown) => void
  setupOnly?: boolean
  launchChoice?: AgentLaunchChoice
  launchInputs?: WorktreeCreationRequest['launchInputs']
  legacyLaunchInputs?: WorktreeCreationRequest['legacyLaunchInputs']
}

export function buildQuickCreationRequest(
  input: QuickCreationRequestInput
): WorktreeCreationRequest {
  return {
    repoId: input.repoId,
    ...(input.ephemeralVmRecipe ? { ephemeralVmRecipe: input.ephemeralVmRecipe } : {}),
    worktreeCreateProgressMode: input.indeterminateProgress ? 'indeterminate' : 'stepped',
    ...(input.taskSourceContext ? { taskSourceContext: input.taskSourceContext } : {}),
    linkedWorkItem: toFolderWorkspaceLinkedTask(input.linkedWorkItem),
    linkedTaskSourceContext: input.taskSourceContext,
    ...(input.workspaceRunContext ? { workspaceRunContext: input.workspaceRunContext } : {}),
    name: input.workspaceName,
    ...(input.nameWasGenerated ? { nameWasGenerated: true } : {}),
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.displayNameKind ? { displayNameKind: input.displayNameKind } : {}),
    ...(input.selectedRepoIsGit && input.baseBranch ? { baseBranch: input.baseBranch } : {}),
    ...(input.selectedRepoIsGit && input.compareBaseRef
      ? { compareBaseRef: input.compareBaseRef }
      : {}),
    setupDecision: input.setupDecision,
    ...(input.selectedRepoIsGit && input.sparseDirectories
      ? {
          sparseCheckout: {
            directories: input.sparseDirectories,
            ...(input.sparsePresetId ? { presetId: input.sparsePresetId } : {})
          }
        }
      : {}),
    ...(input.telemetrySource ? { telemetrySource: input.telemetrySource } : {}),
    ...(input.linkedIssue != null ? { linkedIssue: input.linkedIssue } : {}),
    ...(input.linkedPR != null ? { linkedPR: input.linkedPR } : {}),
    ...(input.pushTarget ? { pushTarget: input.pushTarget } : {}),
    agent: input.agent,
    ...(input.agentLaunchRoute ? { agentLaunchRoute: input.agentLaunchRoute } : {}),
    ...(input.launchInputs ? { launchInputs: input.launchInputs } : {}),
    ...(input.legacyLaunchInputs ? { legacyLaunchInputs: input.legacyLaunchInputs } : {}),
    ...(input.creationStartup ? { creationStartup: input.creationStartup } : {}),
    ...(input.linkedLinearIssue ? { linkedLinearIssue: input.linkedLinearIssue } : {}),
    ...(input.linkedLinearIssueWorkspaceId !== undefined
      ? { linkedLinearIssueWorkspaceId: input.linkedLinearIssueWorkspaceId }
      : {}),
    ...(input.linkedLinearIssueOrganizationUrlKey !== undefined
      ? { linkedLinearIssueOrganizationUrlKey: input.linkedLinearIssueOrganizationUrlKey }
      : {}),
    ...(input.branchNameOverride ? { branchNameOverride: input.branchNameOverride } : {}),
    ...(input.branchIntent ? { branchIntent: input.branchIntent } : {}),
    ...(input.parentWorktreeId ? { parentWorktreeId: input.parentWorktreeId } : {}),
    ...(input.workspaceStatus ? { workspaceStatus: input.workspaceStatus } : {}),
    ...(input.includeGitLabLinks && input.linkedGitLabMR != null
      ? { linkedGitLabMR: input.linkedGitLabMR }
      : {}),
    ...(input.includeGitLabLinks && input.linkedGitLabIssue != null
      ? { linkedGitLabIssue: input.linkedGitLabIssue }
      : {}),
    ...(input.startup ? { startup: input.startup } : {}),
    ...(input.hookPreparation ? { hookPreparation: input.hookPreparation } : {}),
    ...(input.issueCommand ? { issueCommand: input.issueCommand } : {}),
    pendingFirstAgentMessageRename: input.pendingFirstAgentMessageRename,
    note: input.note,
    startupPlan: input.startupPlan,
    quickPrompt: input.quickPrompt,
    ...(input.launchDraftPrompt ? { launchDraftPrompt: input.launchDraftPrompt } : {}),
    promptDelivery: input.promptDelivery,
    quickTelemetry: input.quickTelemetry,
    ...(input.suppressTerminalFocusOnCompletion ? { suppressTerminalFocusOnCompletion: true } : {}),
    ...(input.agent === null ? { setupOnly: input.setupOnly } : {})
  }
}
