import { translate } from '@/i18n/i18n'
import {
  buildAgentLaunchRouteInput,
  type AgentLaunchRouteArgs,
  type AgentLaunchRouteStore
} from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import {
  resolveAgentLaunchRoute,
  structuredAgentLaunchSupported,
  type AgentLaunchRoute
} from '@/lib/agent-session/launch/routing/agent-launch-routing'
import type { AgentStartedTelemetry } from '@/lib/workspace/creation/worktree-startup-payload'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import type { AgentStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-startup'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { LinkedPluginTask } from '../../../../../shared/plugins/tasks/plugin-task-link'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import type { GitPushTarget } from '../../../../../shared/worktree/types'
import type { WorkspaceCreationTargetResolution } from '@/lib/workspace/creation/project-host-workspace-target'
import type { OrcaVmRecipe } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { SetupDecision } from '../../../../../shared/worktree/create-types'
import { toFolderWorkspaceLinkedTask } from '@/lib/workspace/creation/folder/folder-workspace-source-selection'

export function quickLaunchRoutes(
  store: AgentLaunchRouteStore,
  {
    agent,
    choice,
    ...args
  }: Omit<AgentLaunchRouteArgs, 'agent'> & {
    agent: string | null
    choice?: AgentLaunchChoice
  }
): Pick<AgentLaunchChoice, 'requestedSurface'> & {
  agentLaunchRoute: AgentLaunchRoute
  canSwitchToChat?: boolean
} {
  if (!agent) {
    return { agentLaunchRoute: 'terminal-tui' }
  }
  const input = buildAgentLaunchRouteInput(store, { ...args, agent })
  const agentLaunchRoute = choice?.route ?? resolveAgentLaunchRoute(input)
  return {
    agentLaunchRoute,
    requestedSurface: choice?.requestedSurface,
    canSwitchToChat: agentLaunchRoute === 'terminal-tui' && structuredAgentLaunchSupported(input)
  }
}

export function buildEphemeralVmRecipeRequest(
  sourceRepoId: string,
  recipeId: string | null,
  recipes: readonly OrcaVmRecipe[],
  workspaceTarget: WorkspaceCreationTargetResolution
): WorktreeCreationRequest['ephemeralVmRecipe'] {
  if (!recipeId || workspaceTarget.status !== 'ready') {
    return undefined
  }
  const checkoutMode = recipes.find((recipe) => recipe.id === recipeId)?.checkoutMode
  return {
    sourceRepoId,
    recipeId,
    projectId: workspaceTarget.target.projectId,
    ...(checkoutMode ? { checkoutMode } : {})
  }
}

export type QuickCreationRequestInput = {
  repoId: string
  ephemeralVmRecipe: WorktreeCreationRequest['ephemeralVmRecipe']
  indeterminateProgress: boolean
  taskSourceContext: TaskSourceContext | null
  linkedWorkItem: LinkedWorkItemSummary | null
  linkedPluginTask?: WorktreeCreationRequest['linkedPluginTask']
  workspaceRunContext: WorktreeCreationRequest['workspaceRunContext']
  workspaceName: string
  nameWasGenerated: boolean
  displayName: string | undefined
  displayNameKind?: 'generated' | 'user'
  selectedRepoIsGit: boolean
  baseBranch: string | undefined
  memberBaseBranches?: Record<string, string>
  selectedGitMemberIds?: string[]
  compareBaseRef: string | undefined
  setupDecision: SetupDecision
  sparseCheckout: WorktreeCreationRequest['sparseCheckout']
  telemetrySource: WorktreeCreationRequest['telemetrySource']
  linkedIssue: number | null
  linkedPR: number | null
  pushTarget: GitPushTarget | undefined
  agent: string | null
  agentLaunchRoute?: WorktreeCreationRequest['agentLaunchRoute']
  requestedSurface?: WorktreeCreationRequest['requestedSurface']
  canSwitchToChat?: boolean
  launchInputs?: WorktreeCreationRequest['launchInputs']
  legacyLaunchInputs?: WorktreeCreationRequest['legacyLaunchInputs']
  linkedLinearIssue: string | undefined
  linkedLinearIssueWorkspaceId: string | undefined
  linkedLinearIssueOrganizationUrlKey: string | undefined
  branchNameOverride: string | undefined
  branchIntent?: WorktreeCreationRequest['branchIntent']
  parentWorktreeId: string | null
  submittedActiveWorkspace: WorktreeCreationRequest['submittedActiveWorkspace']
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
  promptImages?: WorktreeCreationRequest['promptImages']
  launchDraftPrompt: string | null | undefined
  promptDelivery: 'draft' | 'auto-submit'
  quickTelemetry: AgentStartedTelemetry | null
  suppressTerminalFocusOnCompletion: boolean
  setupOnly: boolean
}

export type QuickSubmitOptions = {
  /** Images sent with the typed prompt, for a launch that opens a chat. */
  promptImages?: WorktreeCreationRequest['promptImages']
  onLegacyPreparationFailure?: (error: unknown) => void
  setupOnly?: boolean
  /** Without an agent: what the new workspace's terminal runs first. */
  terminalCommand?: string
  /** The start page's draft that this create uses up. */
  startPageDraft?: WorktreeCreationRequest['startPageDraft']
  /** Shows the form a failed create kept; false where it is gone and has to be opened anew. */
  onReopen?: () => boolean
  /** Opens a form as this one was when Create was pressed. */
  openForm: () => void
  launchChoice?: AgentLaunchChoice
  /** The pick or its default asks for a chat, even where no host exists yet to open it. */
  preferChat?: boolean
  launchInputs?: WorktreeCreationRequest['launchInputs']
  legacyLaunchInputs?: WorktreeCreationRequest['legacyLaunchInputs']
  /** Draft typed into the agent after launch (not sent for folder-group targets). */
  agentDraft?: string
  /** Session options (e.g. model, effort) layered over the agent's defaults for this launch. */
  sessionOptions?: Record<string, string>
  /** Plugin task the new workspace links back to. */
  linkedPluginTask?: LinkedPluginTask
}

export function buildQuickCreationRequest(
  input: QuickCreationRequestInput
): WorktreeCreationRequest {
  const selection = input.selectedGitMemberIds && new Set(input.selectedGitMemberIds)
  const memberBaseBranches =
    selection && input.memberBaseBranches
      ? Object.fromEntries(
          Object.entries(input.memberBaseBranches).filter(([id]) => selection.has(id))
        )
      : input.memberBaseBranches
  return {
    repoId: input.repoId,
    ...(input.ephemeralVmRecipe ? { ephemeralVmRecipe: input.ephemeralVmRecipe } : {}),
    worktreeCreateProgressMode: input.indeterminateProgress ? 'indeterminate' : 'stepped',
    ...(input.taskSourceContext ? { taskSourceContext: input.taskSourceContext } : {}),
    linkedWorkItem: toFolderWorkspaceLinkedTask(input.linkedWorkItem),
    linkedTaskSourceContext: input.taskSourceContext,
    ...(input.linkedPluginTask ? { linkedPluginTask: input.linkedPluginTask } : {}),
    ...(input.workspaceRunContext ? { workspaceRunContext: input.workspaceRunContext } : {}),
    name: input.workspaceName,
    ...(input.nameWasGenerated ? { nameWasGenerated: true } : {}),
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.displayNameKind ? { displayNameKind: input.displayNameKind } : {}),
    ...(input.selectedRepoIsGit && input.baseBranch ? { baseBranch: input.baseBranch } : {}),
    ...(input.selectedGitMemberIds ? { selectedGitMemberIds: input.selectedGitMemberIds } : {}),
    ...(memberBaseBranches && Object.keys(memberBaseBranches).length > 0
      ? { memberBaseBranches }
      : {}),
    ...(input.selectedRepoIsGit && input.compareBaseRef
      ? { compareBaseRef: input.compareBaseRef }
      : {}),
    setupDecision: input.setupDecision,
    ...(input.sparseCheckout ? { sparseCheckout: input.sparseCheckout } : {}),
    ...(input.telemetrySource ? { telemetrySource: input.telemetrySource } : {}),
    ...(input.linkedIssue != null ? { linkedIssue: input.linkedIssue } : {}),
    ...(input.linkedPR != null ? { linkedPR: input.linkedPR } : {}),
    ...(input.pushTarget ? { pushTarget: input.pushTarget } : {}),
    agent: input.agent,
    ...(input.agentLaunchRoute ? { agentLaunchRoute: input.agentLaunchRoute } : {}),
    ...(input.requestedSurface ? { requestedSurface: input.requestedSurface } : {}),
    ...(input.canSwitchToChat && !input.ephemeralVmRecipe ? { canSwitchToChat: true } : {}),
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
    submittedActiveWorkspace: input.submittedActiveWorkspace,
    ...(input.workspaceStatus ? { workspaceStatus: input.workspaceStatus } : {}),
    ...(input.includeGitLabLinks && input.linkedGitLabMR != null
      ? { linkedGitLabMR: input.linkedGitLabMR }
      : {}),
    ...(input.includeGitLabLinks && input.linkedGitLabIssue != null
      ? { linkedGitLabIssue: input.linkedGitLabIssue }
      : {}),
    ...(input.startup && input.agentLaunchRoute !== 'structured-native-chat'
      ? { startup: input.startup }
      : {}),
    ...(input.hookPreparation ? { hookPreparation: input.hookPreparation } : {}),
    ...(input.issueCommand ? { issueCommand: input.issueCommand } : {}),
    pendingFirstAgentMessageRename: input.pendingFirstAgentMessageRename,
    note: input.note,
    startupPlan: input.startupPlan,
    quickPrompt: input.quickPrompt,
    ...(input.promptImages?.length ? { promptImages: input.promptImages } : {}),
    ...(input.launchDraftPrompt ? { launchDraftPrompt: input.launchDraftPrompt } : {}),
    promptDelivery: input.promptDelivery,
    quickTelemetry: input.quickTelemetry,
    ...(input.suppressTerminalFocusOnCompletion ? { suppressTerminalFocusOnCompletion: true } : {}),
    ...(input.agent === null ? { setupOnly: input.setupOnly } : {})
  }
}

export function setupChangedError(): Error {
  return new Error(
    translate(
      'auto.hooks.useComposerState.setupChangedDuringCreate',
      'The setup script or its run setting was changed elsewhere. Check it, then create again.'
    )
  )
}

export function setupStartupPolicyError(): Error {
  return new Error(
    translate(
      'auto.hooks.useComposerState.setupAgentStartupPolicySaveFailed',
      'Failed to save setup startup behavior.'
    )
  )
}
