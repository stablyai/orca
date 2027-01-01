import type { StartPageDraftLink } from '@/store/slices/ui/start-page-state'
import type { LaunchAgentStartupPromptPlan } from '@/lib/agent-session/launch/prompt/launch-agent-startup-prompt-plan'
import type { agentPickerLaunchInputs } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { worktreeIdsEqual } from '../../../../../shared/worktree/id'
import type {
  WorkspaceLinkedItem as FolderWorkspaceLinkedTask,
  GitPushTarget,
  WorkspaceLinkedItem,
  WorkspaceStatus
} from '../../../../../shared/worktree/types'
import type { WorkspaceSource as WorkspaceCreateTelemetrySource } from '../../../../../shared/workspace/creation/workspace-source'
import type {
  CreateSparseCheckoutRequest,
  CreateWorktreeArgs,
  SetupDecision,
  WorktreeCheckoutProgress
} from '../../../../../shared/worktree/create-types'
import type { WorktreeStartupLaunch } from '../../../../../shared/worktree/creation/launch-types'

import type { ActiveWorkspaceSelection } from '@/store/slices/worktrees/create/worktree-create-payload'
import type { AgentStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-startup'
import type { AgentStartedTelemetry } from '@/lib/workspace/creation/worktree-startup-payload'
import type {
  TaskSourceContext,
  WorkspaceRunContext
} from '../../../../../shared/work-items/task-source-context'
import type { AgentLaunchRoute } from '@/lib/agent-session/launch/routing/agent-launch-routing'
import type { AgentLaunchSurface } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { EnvironmentDoctorCheck } from '../../../../../shared/workspace-setup/environment-doctor/environment-doctor-types'
import type { NativeChatComposerDraftImage } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { AgentJournalSkillRef } from '../../../../../shared/agent-session/journal/agent-session-journal-types'

/** Creation phases include renderer preflight, base fetch and worktree add; remote/runtime can skip git phases, while VM recipes provision before runtime creation. */
export type WorktreeCreationPhase = 'preparing' | 'provisioning-vm' | 'fetching' | 'creating'

type WorktreeCreationProgressMode = 'stepped' | 'indeterminate'

/** What every host answers a create whose project asks and that carries no choice; it has no code. */
export const SETUP_DECISION_REQUIRED = 'Setup decision required for this repository'

/** Session-only creation intent, including script checks and compatibility planning retained for Retry. */
export type WorktreeCreationRequest = {
  repoId: string
  /** Execution owner retained after script preparation, including retries. */
  executionHostId?: ExecutionHostId
  // Preserve linked-task source ownership separately from execution context so Retry never infers account from run host.
  taskSourceContext?: TaskSourceContext | null
  linkedWorkItem?: WorkspaceLinkedItem | null
  linkedTaskSourceContext?: TaskSourceContext | null
  // Preserve project-first host intent for retry/diagnostics/metadata; repoId remains for older create APIs.
  workspaceRunContext?: WorkspaceRunContext | null
  // Best-effort cleanup owns this VM runtime until workspace handoff succeeds.
  ephemeralVmRuntimeId?: string
  /** Runtime environment created from the VM's pairing code. Used to refresh
   *  live status immediately after the workspace takes ownership. */
  ephemeralVmRuntimeEnvironmentId?: string
  /** Checkout ownership selected by the provisioned recipe. */
  ephemeralVmCheckoutMode?: 'orca-worktree' | 'provisioned-root'
  /** Source-host commit captured before a provisioned-root recipe starts. */
  ephemeralVmExpectedRefHead?: string
  // Retain a serializable recipe so failed creates can rerun provisioning.
  ephemeralVmRecipe?: {
    sourceRepoId: string
    recipeId: string
    projectId: string
    preferChat?: boolean
    checkoutMode?: 'orca-worktree' | 'provisioned-root'
    approvedRecipeHash?: string
  }
  // Capture local/runtime progress routing at submit so focus changes cannot alter Retry behavior.
  worktreeCreateProgressMode?: WorktreeCreationProgressMode
  name: string
  /** True only when `name` came from the creature-name generator; gates host-side retirement. */
  nameWasGenerated?: boolean
  displayName?: string
  displayNameKind?: 'generated' | 'user'
  baseBranch?: string
  compareBaseRef?: string
  setupDecision: SetupDecision
  /** Hash of the setup content confirmed at submit; the host compares it with the created branch's. */
  approvedSetupHash?: string
  approvedSetupHashes?: string[]
  setupNotChecked?: true | 'unreadable'
  /** Inspect and confirm scripts on the captured host after the composer closes. */
  hookPreparation?: {
    executionHostId?: ExecutionHostId
    /** A retry keeps the setup answer it already has. */
    keepsSetupAnswer?: boolean
    confirmVmRecipe?: boolean
    issueCommand?: {
      provider: FolderWorkspaceLinkedTask['provider'] | null
      issueNumber: number
      artifactUrl: string | null
    }
  }
  /** What the issue command is made from; a retry reads and checks it again. */
  issueCommandSource?: NonNullable<WorktreeCreationRequest['hookPreparation']>['issueCommand']
  /** The command text allowed with Run once: a retry does not ask about this same text again. */
  issueCommandAllowedOnce?: string
  sparseCheckout?: CreateSparseCheckoutRequest
  telemetrySource?: WorkspaceCreateTelemetrySource
  linkedIssue?: number
  linkedPR?: number
  pushTarget?: GitPushTarget
  agent: string | null
  /** The staging row can disappear before launch, so it cannot own chat input. */
  showChatWhilePreparing?: boolean
  /** Renderer-owned route decision captured at submit time and reused on retry. */
  agentLaunchRoute?: AgentLaunchRoute
  /** The surface the user picked for `agent`; absent for a default launch. */
  requestedSurface?: AgentLaunchSurface
  /** Both surfaces are available. Leave the agent launch to the window until checkout finishes. */
  canSwitchToChat?: boolean
  launchInputs?: ReturnType<typeof agentPickerLaunchInputs>
  legacyLaunchInputs?: ReturnType<typeof agentPickerLaunchInputs>
  creationStartup?: {
    onLegacyPreparationFailure?: (error: unknown) => void
    sessionOptions?: AgentStartupPlan['sessionOptions']
    launchToken?: string
    legacy: (
      prompt?: string,
      delivery?: 'draft' | 'auto-submit',
      overrides?: {
        agent?: string | null
        launchInputs?: WorktreeCreationRequest['launchInputs']
      }
    ) => {
      startupPlan: AgentStartupPlan | null
      backendStartup: WorktreeStartupLaunch | undefined
      promptPlan?: LaunchAgentStartupPromptPlan
    }
  }
  linkedLinearIssue?: string
  linkedLinearIssueWorkspaceId?: string | null
  linkedLinearIssueOrganizationUrlKey?: string | null
  branchNameOverride?: string
  branchIntent?: CreateWorktreeArgs['branchIntent']
  memberBaseBranches?: Record<string, string>
  selectedGitMemberIds?: string[]
  /** Parent picked in the composer's Advanced drawer. Sidebar nesting only, no git effect. */
  parentWorktreeId?: string
  /** Captured at submit so a workspace activated since, or before Retry, cannot change the folder parent. */
  submittedActiveWorkspace?: ActiveWorkspaceSelection
  workspaceStatus?: WorkspaceStatus
  linkedGitLabMR?: number
  linkedGitLabIssue?: number
  linkedBitbucketPR?: number | null
  linkedAzureDevOpsPR?: number | null
  linkedGiteaPR?: number | null
  // Backend startup payload exists only for self-contained launch; otherwise startupPlan drives it in renderer.
  startup?: WorktreeStartupLaunch
  // Trust-gated repo issue command runs in a split after the first terminal, matching the composer.
  issueCommand?: { command: string; env?: Record<string, string> }
  pendingFirstAgentMessageRename: boolean
  /** Post-create note persisted as the worktree comment. */
  note: string
  // Seed the first terminal only when backend did not launch it; null for blank shells.
  startupPlan: AgentStartupPlan | null
  quickPrompt: string
  /** Images sent with quickPrompt; only a chat launch carries them. */
  promptImages?: readonly NativeChatComposerDraftImage[]
  /** Launch context delivered only as an unsent TUI-input draft (argv prefill or
   *  startup paste); completion seeds the chat-composer copy from it. */
  launchDraftPrompt?: string
  // Composer fixes launchDraftPrompt/quickPrompt delivery beside agentLaunchRoute; never rederive it later.
  promptDelivery?: 'draft' | 'auto-submit'
  quickTelemetry: AgentStartedTelemetry | null
  // Sequential-create completion must preserve focus in the next workspace name field.
  suppressTerminalFocusOnCompletion?: boolean
  /** "None" in the composer: when setup runs, open only its tab instead of an extra shell. */
  setupOnly?: boolean
  /** Unified sidebar only: the draft this came from, kept until the workspace exists. */
  startPageDraft?: StartPageDraftLink
}

type PendingVmEnvironmentCheck = {
  /** `skipped`: the VM's server predates the checks. */
  status: 'running' | 'passed' | 'skipped' | 'failed'
  checks?: readonly EnvironmentDoctorCheck[]
}

export type PendingQueuedChatMessage = {
  id: string
  text: string
  attachments?: readonly NativeChatComposerDraftImage[]
  skills?: readonly AgentJournalSkillRef[]
}

type PendingCreationChatLaunchPick = {
  agent: string
  options?: Readonly<Record<string, string>>
}

/** Session-only creation status drives sidebar/panel and vanishes on reload; completed worktrees reconcile normally. request owns display fields and retry intent so they cannot drift. */
export type PendingWorktreeCreation = {
  creationId: string
  /** Resolved before checkout publication so passive activation can defer its initial surface. */
  worktreeId?: string
  phase: WorktreeCreationPhase
  status: 'creating' | 'error'
  startedAt: number
  // Remote/runtime targets without phase events need one indeterminate spinner, never a checklist stuck at step one.
  indeterminate: boolean
  // Instant folder creates retain the initiating surface; explicit opens and retries reveal progress.
  loaderVisible: boolean
  error?: string
  /** What the user can do about `error`, shown under it in the creation panel. */
  errorHelp?: string
  /** The workspace may exist: `error` says so and Retry is not offered. */
  outcomeUnknown?: true
  provisioningLog?: string
  /** VM creates: the provisioned VM's environment checks, run before the workspace is created. */
  environmentCheck?: PendingVmEnvironmentCheck
  // Local git checkout meter; absent when git emits none or creation runs over SSH/runtime.
  checkoutProgress?: WorktreeCheckoutProgress
  /** Phases entered so far with their start times, so the chat checklist can time each step. */
  phaseLog?: readonly { phase: WorktreeCreationPhase; at: number }[]
  /** Chat message sent before the worktree existed; the chat launch delivers it as its first message. */
  heldChatMessage?: string
  heldChatAttachments?: readonly NativeChatComposerDraftImage[]
  heldChatSkills?: readonly AgentJournalSkillRef[]
  /** Messages sent after the first while still pending; the opened chat takes them in order. */
  queuedChatMessages?: readonly PendingQueuedChatMessage[]
  /** In-memory harness override chosen while the worktree is being created. */
  chatLaunchPick?: PendingCreationChatLaunchPick
  /** The workspace exists, so it owns its VM and can be opened once it has a tab. */
  workspaceCreated?: boolean
  /** The launch owns the captured input until its replacement surface is published. */
  chatInputHandedOff?: boolean
  /** When the worktree was ready and the chat's agent began starting. */
  chatHandedOffAt?: number
  request: WorktreeCreationRequest
}

export function pendingWorktreeCreationIsVisible(
  entry: PendingWorktreeCreation | undefined
): boolean {
  return entry !== undefined && (entry.loaderVisible || entry.status === 'error')
}

export { pendingCreationChatDraftScopeKey } from '#shared/native-chat/input/drafts/draft-namespace'

/** The first message this creation's chat will send: one sent while pending, else the composer's auto-submit prompt. */
export function pendingCreationHeldChatMessage(
  entry: Pick<PendingWorktreeCreation, 'heldChatMessage' | 'request'>
): string | null {
  if (entry.heldChatMessage !== undefined) {
    return entry.heldChatMessage
  }
  const { quickPrompt, promptDelivery } = entry.request
  return promptDelivery !== 'draft' && quickPrompt.trim() ? quickPrompt : null
}

/** The pending chat surface owns the first message and draft; hand both to the chat launch. */
export function withPendingChatInput(
  entry: PendingWorktreeCreation | undefined,
  request: WorktreeCreationRequest
): WorktreeCreationRequest {
  if (!entry || !pendingCreationOpensNativeChat({ phase: entry.phase, request })) {
    return request
  }
  const held = pendingCreationHeldChatMessage({ ...entry, request })
  // The draft prompt was seeded into the pending composer, whose draft the launch moves over.
  const { launchDraftPrompt: _seeded, ...rest } = request
  return { ...rest, quickPrompt: held ?? '', promptDelivery: 'auto-submit' }
}

/** Effective agent for a pending native chat creation, following any pre-launch harness pick. */
export function pendingCreationChatAgent(
  entry: Pick<PendingWorktreeCreation, 'chatLaunchPick' | 'request'> | undefined
): string | null {
  return entry?.chatLaunchPick?.agent ?? entry?.request.agent ?? null
}

/** Effective chat session options for a pending native chat creation. */
export function pendingCreationChatOptions(
  entry: Pick<PendingWorktreeCreation, 'chatLaunchPick' | 'request'> | undefined
): Readonly<Record<string, string>> | undefined {
  return entry?.chatLaunchPick
    ? entry.chatLaunchPick.options
    : (entry?.request.launchInputs?.chatSessionOptions ??
        entry?.request.launchInputs?.sessionOptions)
}

function samePendingOptions(
  a: Readonly<Record<string, string>> | undefined,
  b: Readonly<Record<string, string>> | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

/** Whether a pending create still names the same launch (attempt, agent, options, handoff). */
export function samePendingChatLaunch(
  before: PendingWorktreeCreation,
  current: PendingWorktreeCreation | undefined
): boolean {
  return (
    current !== undefined &&
    current.creationId === before.creationId &&
    current.startedAt === before.startedAt &&
    current.status === 'creating' &&
    !current.chatInputHandedOff &&
    pendingCreationChatAgent(current) === pendingCreationChatAgent(before) &&
    samePendingOptions(pendingCreationChatOptions(current), pendingCreationChatOptions(before))
  )
}

export function canSwitchCreationToChat(entry: PendingWorktreeCreation): boolean {
  return (
    entry.status === 'creating' &&
    !entry.request.hookPreparation &&
    entry.request.canSwitchToChat === true &&
    entry.request.agentLaunchRoute === 'terminal-tui' &&
    entry.request.agent !== null
  )
}

/** True when this creation ends in a native chat, so its pending surface is the chat itself. */
export function pendingCreationOpensNativeChat(
  entry: Pick<PendingWorktreeCreation, 'phase' | 'request' | 'chatLaunchPick'>
): boolean {
  return (
    entry.request.agentLaunchRoute === 'structured-native-chat' &&
    pendingCreationChatAgent(entry) !== null &&
    entry.phase !== 'provisioning-vm' &&
    !entry.request.ephemeralVmRecipe
  )
}

export function findPendingWorktreeCreationId(
  pendingCreations: Readonly<Record<string, PendingWorktreeCreation>> | undefined,
  worktreeId: string | null
): string | null {
  if (!pendingCreations || !worktreeId) {
    return null
  }
  return (
    Object.values(pendingCreations).find(
      (entry) =>
        entry.status === 'creating' &&
        entry.worktreeId !== undefined &&
        worktreeIdsEqual(entry.worktreeId, worktreeId)
    )?.creationId ?? null
  )
}

export function findPendingLinkedWorkItemCreationId(
  pendingCreations: Readonly<Record<string, PendingWorktreeCreation>>,
  request: Pick<
    WorktreeCreationRequest,
    'repoId' | 'linkedIssue' | 'linkedPR' | 'workspaceRunContext'
  >
): string | null {
  if (request.linkedIssue == null && request.linkedPR == null) {
    return null
  }
  const hostId = request.workspaceRunContext?.hostId ?? null
  const match = Object.values(pendingCreations).find(({ request: pending }) => {
    return (
      pending.repoId === request.repoId &&
      pending.linkedIssue === request.linkedIssue &&
      pending.linkedPR === request.linkedPR &&
      (pending.workspaceRunContext?.hostId ?? null) === hostId
    )
  })
  return match?.creationId ?? null
}

/** Show checkout progress only in its live phase so retries/errors cannot display stale meters. */
export function getVisibleCheckoutProgress(
  entry: Pick<PendingWorktreeCreation, 'status' | 'phase' | 'checkoutProgress'>
): WorktreeCheckoutProgress | null {
  return entry.status === 'creating' && entry.phase === 'creating'
    ? (entry.checkoutProgress ?? null)
    : null
}

export function hasPendingCreationName({
  request
}: Pick<PendingWorktreeCreation, 'request'>): boolean {
  return Boolean(request.displayName) || !request.nameWasGenerated
}

/** A generated name says nothing about the work, so creation surfaces never show it. */
export function pendingCreationTitle(
  { status, request }: Pick<PendingWorktreeCreation, 'status' | 'request'>,
  t: Translate
): string {
  if (hasPendingCreationName({ request })) {
    return request.displayName || request.name
  }
  return status === 'creating'
    ? t('auto.lib.pendingWorktreeCreation.creatingNewWorkspace', 'Creating new workspace')
    : t('startPage.newWorkspace', 'New workspace')
}

/** Share in-progress copy between panel/sidebar; callers handle errors. */
export function getCreationProgressLabel(
  entry: Pick<
    PendingWorktreeCreation,
    'status' | 'phase' | 'indeterminate' | 'request' | 'checkoutProgress' | 'environmentCheck'
  >,
  t: Translate = translate
): string {
  const checkout = getVisibleCheckoutProgress(entry)
  if (checkout) {
    return t(
      'auto.lib.pendingWorktreeCreation.checkingOutFiles',
      'Checking out files… {{percent}}%',
      { percent: checkout.percent }
    )
  }
  if (entry.phase === 'provisioning-vm') {
    return entry.environmentCheck?.status === 'failed'
      ? t('auto.lib.pendingWorktreeCreation.vmChecksFailed', 'Environment checks failed')
      : entry.environmentCheck
        ? t('auto.lib.pendingWorktreeCreation.checkingVmEnvironment', 'Checking VM environment…')
        : t('auto.lib.pendingWorktreeCreation.provisioningVm', 'Provisioning VM…')
  }
  if (entry.indeterminate) {
    return t('auto.lib.pendingWorktreeCreation.settingUpWorkspace', 'Setting up your workspace…')
  }
  if (entry.phase === 'preparing') {
    return t('auto.lib.pendingWorktreeCreation.preparingWorkspace', 'Preparing workspace…')
  }
  return entry.phase === 'creating'
    ? t('auto.lib.pendingWorktreeCreation.creatingWorktree', 'Creating worktree…')
    : t('auto.lib.pendingWorktreeCreation.fetchingBaseBranch', 'Fetching base branch…')
}

/** The host refused for a missing Run/Skip. */
export function needsSetupDecision(entry: PendingWorktreeCreation): boolean {
  return (
    entry.status === 'error' &&
    entry.error === SETUP_DECISION_REQUIRED &&
    !entry.request.ephemeralVmRecipe
  )
}
