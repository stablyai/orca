import type { WorktreeStartupLaunch } from '../../../../../../shared/worktree/creation/launch-types'
import type { agentPickerLaunchInputs } from '../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { toAgentLaunchPreferences } from '../../../../../../shared/agent-launch/choices/agent-launch-preferences'
import { pickApprovedSetupHashes } from '../../../../../../shared/worktree/creation/approved-setup-hashes'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import type {
  CreateWorktreeArgs,
  CreateWorktreeResult
} from '../../../../../../shared/worktree/create-types'
import type { Project, ProjectHostSetup } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { PersistedTrustedOrcaHooks } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { approvedOrcaHookContentHashes } from '../../../../../../shared/workspace-setup/hooks/orca-hook-trust-entries'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { WorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type {
  CrossStoreInferredSource,
  CrossStoreParentRef
} from '../../../../../../shared/worktree/lineage-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import type { WorkspaceLinkedItem } from '../../../../../../shared/worktree/types'
import type {
  RepoHookSettings,
  ShippedRepoHookSettings
} from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { getIntlLocale, translate } from '../../../../i18n/i18n'

/**
 * Matches the `worktree.create` schema cap. Settings can hold longer scripts, but
 * sending one would reject the whole create, so oversized scripts are left behind
 * (never truncated) and reported through `warnings`.
 */
export const MAX_SHIPPED_HOOK_SCRIPT_LENGTH = 100_000

export type PickedClientHookSettings = {
  hookSettings?: ShippedRepoHookSettings
  warnings: string[]
}

/** Only scripts and policies travel to a runtime host; paths and repo ids stay on this machine. */
export function pickClientHookSettings(
  hookSettings: RepoHookSettings | undefined
): PickedClientHookSettings {
  if (!hookSettings) {
    return { warnings: [] }
  }
  const warnings: string[] = []
  const scripts: NonNullable<ShippedRepoHookSettings['scripts']> = {}
  for (const kind of ['setup', 'archive'] as const) {
    const script = hookSettings.scripts?.[kind]
    if (!script?.trim()) {
      continue
    }
    if (script.length > MAX_SHIPPED_HOOK_SCRIPT_LENGTH) {
      const limit = MAX_SHIPPED_HOOK_SCRIPT_LENGTH.toLocaleString(getIntlLocale())
      warnings.push(
        kind === 'setup'
          ? translate(
              'components.toastFallbacks.setupScriptNotSentTooLarge',
              'The setup script was not sent to the workspace host because it exceeds {{limit}} characters.',
              { limit }
            )
          : translate(
              'components.toastFallbacks.archiveScriptNotSentTooLarge',
              'The archive script was not sent to the workspace host because it exceeds {{limit}} characters.',
              { limit }
            )
      )
      continue
    }
    scripts[kind] = script
  }
  const picked: ShippedRepoHookSettings = {
    ...(Object.keys(scripts).length > 0 ? { scripts } : {}),
    ...(hookSettings.setupRunPolicy ? { setupRunPolicy: hookSettings.setupRunPolicy } : {}),
    ...(hookSettings.commandSourcePolicy
      ? { commandSourcePolicy: hookSettings.commandSourcePolicy }
      : {})
  }
  return {
    hookSettings:
      picked.scripts || picked.setupRunPolicy || picked.commandSourcePolicy ? picked : undefined,
    warnings
  }
}

export type ActiveWorkspaceSelection = {
  activeWorkspaceKey: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
}

/** Create choices that steer the call itself or are packed differently for each transport. */
export type CreateWorktreeCallOptions = {
  branchIntent?: CreateWorktreeArgs['branchIntent']
  /** Optional per-member base branch overrides for multi-repo TaskFolders, keyed by ProjectMember.id. */
  memberBaseBranches?: Record<string, string>
  selectedGitMemberIds?: string[]
  /** Captured before background preparation so navigation cannot retarget creation. */
  executionHostId?: ExecutionHostId
  linkedWorkItem?: WorkspaceLinkedItem | null
  linkedTaskSourceContext?: TaskSourceContext | null
  /** Lets the owning runtime launch and prefill a task agent without first creating an idle shell. */
  startupDraft?: string
  /** A terminal agent the owning host may plan from its own settings; `startup` stays the fallback. */
  hostAgentLaunch?: HostAgentLaunch
  creationAgentLaunch?: HostAgentLaunch & {
    inputs?: ReturnType<typeof agentPickerLaunchInputs>
    draft?: string
  }
  legacyStartup?: () => WorktreeStartupLaunch | undefined
  /** Agent this window starts after the create, so its host can refuse it before. */
  agentStartedLater?: TuiAgent
  setupOnly?: boolean
  hookTrustContext?: 'vm'
  /** Hash of the confirmed setup content; see CreateWorktreeArgs. */
  approvedSetupHash?: string
  approvedSetupHashes?: string[]
  setupNotChecked?: true | 'unreadable'
  /** True only when `name` came from the creature-name generator; gates host-side retirement. */
  nameWasGenerated?: boolean
  displayNameKind?: CreateWorktreeArgs['displayNameKind']
  /** Parent picked in the composer. Sets sidebar nesting only; ignored if it no longer exists. */
  parentWorktreeId?: string
  /** Active workspace at submit, for the implicit folder parent; absent reads the live one. */
  submittedActiveWorkspace?: ActiveWorkspaceSelection
  /** Saved with the workspace, so a task id in it nests the workspace at creation. */
  note?: string
  provisionedRoot?: {
    runtimeId: string
    executionHostId: ExecutionHostId
    expectedPath: string
    expectedRefHead?: string
  }
}

/** What a `createWorktree` caller chooses; `creationId` ties backend progress to a pending creation. */
export type CreateWorktreeCall = Pick<
  CreateWorktreeArgs,
  | 'repoId'
  | 'name'
  | 'baseBranch'
  | 'setupDecision'
  | 'sparseCheckout'
  | 'telemetrySource'
  | 'displayName'
  | 'linkedIssue'
  | 'linkedPR'
  | 'pushTarget'
  | 'createdWithAgent'
  | 'linkedLinearIssue'
  | 'branchNameOverride'
  | 'workspaceStatus'
  | 'linkedGitLabMR'
  | 'linkedGitLabIssue'
  | 'startup'
  | 'pendingFirstAgentMessageRename'
  | 'creationId'
  | 'linkedLinearIssueWorkspaceId'
  | 'linkedLinearIssueOrganizationUrlKey'
  | 'linkedBitbucketPR'
  | 'linkedAzureDevOpsPR'
  | 'linkedGiteaPR'
  | 'compareBaseRef'
> & { options?: CreateWorktreeCallOptions }

export type HostAgentLaunch = {
  agent: TuiAgent
  prompt?: string
  launchSource?: string
}

/** `hostPlannedStartup`: the host was asked to build the agent launch, so no desktop plan may run.
 * `hostOwnsCreateSettings`: the host used its own create settings, so choices about them belong there. */
export type CreatedWorktreeResult = CreateWorktreeResult & {
  hostPlannedStartup?: true
  hostOwnsCreateSettings?: true
}

/** Pack create inputs once for both transports; retry-specific fields live in WorktreeCreateAttempt. */
export type WorktreeCreateRequest = Omit<CreateWorktreeArgs, 'parentWorkspace' | 'manualOrder'> & {
  options?: CreateWorktreeCallOptions
}

/** Per-attempt values: names carry the conflict-retry suffix, the parent can be dropped on retry. */
export type WorktreeCreateAttempt = {
  name: string
  branchNameOverride?: string
  parentWorkspace?: WorkspaceKey
  /** A parent on another machine, named by its own store before the first attempt. */
  crossStoreParent?: CrossStoreParentRef
  /** Set when this desktop inferred `crossStoreParent` (a task id in the note) rather than a pick. */
  crossStoreParentInferredFrom?: CrossStoreInferredSource
  manualOrder?: number
  /** The host refused this creation's retry key, so the create goes out without one. */
  withoutRetryKey?: true
}

/** Fields both transports spell the same way; one builder keeps IPC and RPC payloads from drifting. */
function sharedCreateFields(
  request: WorktreeCreateRequest,
  attempt: WorktreeCreateAttempt
): Omit<CreateWorktreeArgs, 'repoId' | 'startup' | 'creationId'> {
  const { options } = request
  return {
    name: attempt.name,
    ...(options?.nameWasGenerated ? { nameWasGenerated: true } : {}),
    baseBranch: request.baseBranch,
    ...(options?.selectedGitMemberIds
      ? { selectedGitMemberIds: options.selectedGitMemberIds }
      : {}),
    ...(options?.memberBaseBranches && Object.keys(options.memberBaseBranches).length > 0
      ? { memberBaseBranches: options.memberBaseBranches }
      : {}),
    ...(request.compareBaseRef ? { compareBaseRef: request.compareBaseRef } : {}),
    ...(attempt.branchNameOverride ? { branchNameOverride: attempt.branchNameOverride } : {}),
    ...(request.branchIntent ? { branchIntent: request.branchIntent } : {}),
    setupDecision: request.setupDecision,
    ...(options ? pickApprovedSetupHashes(options) : {}),
    ...(options?.setupOnly !== undefined ? { setupOnly: options.setupOnly } : {}),
    sparseCheckout: request.sparseCheckout,
    ...(request.displayName ? { displayName: request.displayName } : {}),
    ...((request.displayNameKind ?? options?.displayNameKind)
      ? { displayNameKind: request.displayNameKind ?? options?.displayNameKind }
      : {}),
    ...(request.telemetrySource ? { telemetrySource: request.telemetrySource } : {}),
    ...(request.linkedIssue !== undefined ? { linkedIssue: request.linkedIssue } : {}),
    ...(request.linkedPR !== undefined ? { linkedPR: request.linkedPR } : {}),
    ...(request.pushTarget ? { pushTarget: request.pushTarget } : {}),
    ...(request.createdWithAgent ? { createdWithAgent: request.createdWithAgent } : {}),
    ...(request.pendingFirstAgentMessageRename === true && request.createdWithAgent
      ? { pendingFirstAgentMessageRename: true }
      : {}),
    ...(request.linkedLinearIssue !== undefined
      ? { linkedLinearIssue: request.linkedLinearIssue }
      : {}),
    ...(request.linkedLinearIssueWorkspaceId !== undefined
      ? { linkedLinearIssueWorkspaceId: request.linkedLinearIssueWorkspaceId }
      : {}),
    ...(request.linkedLinearIssueOrganizationUrlKey !== undefined
      ? {
          linkedLinearIssueOrganizationUrlKey: request.linkedLinearIssueOrganizationUrlKey
        }
      : {}),
    ...(attempt.manualOrder !== undefined ? { manualOrder: attempt.manualOrder } : {}),
    ...(request.creationId && !attempt.withoutRetryKey
      ? { clientMutationId: request.creationId }
      : {}),
    ...(attempt.parentWorkspace ? { parentWorkspace: attempt.parentWorkspace } : {}),
    ...(attempt.crossStoreParent ? { crossStoreParent: attempt.crossStoreParent } : {}),
    ...(options?.note ? { comment: options.note } : {}),
    ...(request.workspaceStatus !== undefined ? { workspaceStatus: request.workspaceStatus } : {}),
    ...(request.linkedGitLabMR !== undefined ? { linkedGitLabMR: request.linkedGitLabMR } : {}),
    ...(request.linkedGitLabIssue !== undefined
      ? { linkedGitLabIssue: request.linkedGitLabIssue }
      : {}),
    ...(request.linkedBitbucketPR !== undefined
      ? { linkedBitbucketPR: request.linkedBitbucketPR }
      : {}),
    ...(request.linkedAzureDevOpsPR !== undefined
      ? { linkedAzureDevOpsPR: request.linkedAzureDevOpsPR }
      : {}),
    ...(request.linkedGiteaPR !== undefined ? { linkedGiteaPR: request.linkedGiteaPR } : {}),
    ...(options?.linkedWorkItem !== undefined ? { linkedWorkItem: options.linkedWorkItem } : {}),
    ...(options?.linkedTaskSourceContext !== undefined
      ? { linkedTaskSourceContext: options.linkedTaskSourceContext }
      : {})
  }
}

export function localCompanionSetupApprovals(
  state: {
    repos: readonly Repo[]
    projects: readonly Project[]
    projectHostSetups: readonly ProjectHostSetup[]
    trustedOrcaHooks: PersistedTrustedOrcaHooks
  },
  anchorId: string
): NonNullable<CreateWorktreeArgs['companionSetupApprovals']> {
  const setup = state.projectHostSetups?.find(
    (candidate) => candidate.repoId === anchorId && candidate.hostId === LOCAL_EXECUTION_HOST_ID
  )
  const members = setup && state.projects.find((project) => project.id === setup.projectId)?.members
  const approvals: NonNullable<CreateWorktreeArgs['companionSetupApprovals']> = []
  for (const { kind, repoId } of members ?? []) {
    if (kind !== 'git' || !repoId || repoId === anchorId) {
      continue
    }
    // Persisted approvals are keyed by ID, so a second host makes their owner ambiguous.
    const matches = state.repos.filter((repo) => repo.id === repoId)
    if (matches.length !== 1 || getRepoExecutionHostId(matches[0]) !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    const hashes = state.trustedOrcaHooks[repoId]?.all
      ? 'all'
      : approvedOrcaHookContentHashes(state.trustedOrcaHooks, repoId, 'setup')
    if (hashes.length) {
      approvals.push({ repoId, sourcePath: matches[0].path, hashes })
    }
  }
  return approvals
}

export function buildLocalWorktreeCreateArgs(
  request: WorktreeCreateRequest,
  attempt: WorktreeCreateAttempt
): CreateWorktreeArgs {
  return {
    repoId: request.repoId,
    ...(request.companionSetupApprovals?.length
      ? { companionSetupApprovals: request.companionSetupApprovals }
      : {}),
    ...sharedCreateFields(request, attempt),
    ...(request.startup ? { startup: request.startup } : {}),
    ...(request.creationId ? { creationId: request.creationId } : {})
  }
}

export function buildRuntimeWorktreeCreateParams(
  request: WorktreeCreateRequest,
  attempt: WorktreeCreateAttempt,
  hostAgentLaunch?: HostAgentLaunch,
  creationAgentLaunch?: CreateWorktreeCallOptions['creationAgentLaunch'],
  clientHookSettings?: ShippedRepoHookSettings
): Record<string, unknown> {
  const { startup, options } = request
  return {
    repo: request.repoId,
    ...sharedCreateFields(request, attempt),
    // Why: the host defaults a bare parent (same- or cross-store) to CLI provenance; app picks are manual.
    ...(attempt.crossStoreParentInferredFrom
      ? { crossStoreParentInferredFrom: attempt.crossStoreParentInferredFrom }
      : attempt.parentWorkspace || attempt.crossStoreParent
        ? { parentWorkspaceOrigin: 'manual' }
        : {}),
    // Switch point: a host lists the window's creation under its id only on the dark path.
    ...(ORCA_SIDEBAR_INPUTS_IS_MAIN && request.creationId
      ? { creationId: request.creationId }
      : {}),
    // Local Settings scripts live in this machine's store; a capable host merges them for this create.
    ...(clientHookSettings ? { hookSettings: clientHookSettings } : {}),
    ...(options?.startupDraft ? { startupDraft: options.startupDraft } : {}),
    ...(options?.agentStartedLater ? { agentStartedLater: options.agentStartedLater } : {}),
    ...(creationAgentLaunch
      ? {
          ...(creationAgentLaunch.draft
            ? {
                startupDraft: creationAgentLaunch.draft
              }
            : buildHostAgentLaunchParams(creationAgentLaunch)),
          ...(creationAgentLaunch.inputs?.agentArgs !== undefined
            ? { startupAgentArgs: creationAgentLaunch.inputs.agentArgs }
            : {}),
          ...(creationAgentLaunch.inputs?.sessionOptions
            ? { startupSessionOptions: creationAgentLaunch.inputs.sessionOptions }
            : {}),
          ...(toAgentLaunchPreferences(
            creationAgentLaunch.inputs?.sessionOptions,
            creationAgentLaunch.agent
          )
            ? {
                startupLaunchPreferences: toAgentLaunchPreferences(
                  creationAgentLaunch.inputs?.sessionOptions,
                  creationAgentLaunch.agent
                )
              }
            : {})
        }
      : hostAgentLaunch
        ? buildHostAgentLaunchParams(hostAgentLaunch)
        : startup
          ? {
              startupCommand: startup.command,
              ...(startup.env ? { startupEnv: startup.env } : {}),
              ...(startup.launchConfig ? { startupLaunchConfig: startup.launchConfig } : {}),
              ...(startup.startupCommandDelivery
                ? { startupCommandDelivery: startup.startupCommandDelivery }
                : {}),
              activate: true
            }
          : {})
  }
}

// Why: the host carries `startupPrompt` in the launch line or sends it after readiness, as the
// desktop plan did, and refuses an agent it has disabled.
function buildHostAgentLaunchParams(launch: HostAgentLaunch): Record<string, unknown> {
  return {
    startupAgent: launch.agent,
    ...(launch.prompt ? { startupPrompt: launch.prompt } : {}),
    ...(launch.launchSource ? { launchSource: launch.launchSource } : {}),
    activate: true
  }
}
