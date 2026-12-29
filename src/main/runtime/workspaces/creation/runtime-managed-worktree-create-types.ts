import type { SetupAgentStartupPolicy } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { SessionOptionValue } from '../../../../shared/native-chat/input/native-chat-session-options'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { AgentLaunchPreferences } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { CreateWorktreeArgs } from '../../../../shared/worktree/create-types'
import type {
  AutomationWorkspaceProvenance,
  CliWorkspaceProvenance,
  GitPushTarget,
  OrchestrationWorkspaceProvenance,
  WorkspaceBotOwner,
  WorkspaceLinkedItem,
  WorkspaceAttachment,
  Worktree
} from '../../../../shared/worktree/types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { WorkspaceSource as WorkspaceCreateTelemetrySource } from '../../../../shared/workspace/creation/workspace-source'
import type { WorktreeStartupLaunch } from '../../../../shared/worktree/creation/launch-types'
import type {
  CrossStoreInferredSource,
  CrossStoreParentRef
} from '../../../../shared/worktree/lineage-types'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import type { WorktreeStartupDraftPaste } from '../startup/runtime-worktree-agent-startup'
import type { RuntimeNavigationTarget } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { RuntimeRepoSelector } from '../catalog/runtime-repo-selector'

export type RuntimeManagedWorktreeCreateArgs = {
  /** Its caller gave up: no startup agent spawns and no startup prompt is sent after this aborts. */
  signal?: AbortSignal
  /** A create someone asked for (UI, CLI, agent or paired client): its terminals may start a stopped WSL distro. */
  wslUserAct?: true
  /** Local desktop window that initiated the create; absent for CLI, agent, and remote callers. */
  creatorWindowKey?: string
  repoSelector: RuntimeRepoSelector
  name: string
  nameWasGenerated?: boolean
  navigation?: RuntimeNavigationTarget
  baseBranch?: string
  memberBaseBranches?: Record<string, string>
  selectedGitMemberIds?: string[]
  compareBaseRef?: string
  branchNameOverride?: string
  branchIntent?: CreateWorktreeArgs['branchIntent']
  linkedIssue?: number | null
  linkedPR?: number | null
  linkedLinearIssue?: string
  linkedLinearIssueWorkspaceId?: string | null
  linkedLinearIssueOrganizationUrlKey?: string | null
  linkedGitLabMR?: number | null
  linkedGitLabIssue?: number | null
  linkedBitbucketPR?: number | null
  linkedAzureDevOpsPR?: number | null
  linkedGiteaPR?: number | null
  linkedWorkItem?: WorkspaceLinkedItem | null
  linkedItems?: WorkspaceAttachment[]
  linkedTaskSourceContext?: TaskSourceContext | null
  comment?: string
  displayName?: string
  displayNameKind?: CreateWorktreeArgs['displayNameKind']
  telemetrySource?: WorkspaceCreateTelemetrySource
  workspaceStatus?: string
  manualOrder?: number
  nestWorkspaces?: boolean
  refreshLocalBaseRefOnWorktreeCreate?: boolean
  localBaseRefSuggestionDismissed?: boolean
  sparseCheckout?: { directories: string[]; presetId?: string }
  pushTarget?: GitPushTarget
  runHooks?: boolean
  activate?: boolean
  setupDecision?: 'run' | 'skip' | 'inherit'
  setupAgentStartupPolicy?: SetupAgentStartupPolicy
  /** SHA-256 of the setup content the client approved; see CreateWorktreeArgs. */
  approvedSetupHash?: string
  approvedSetupHashes?: string[]
  setupOnly?: boolean
  awaitTerminalProvisioning?: boolean
  observeSetupCompletion?: boolean
  createdWithAgent?: TuiAgent
  /** The client starts this agent after the create: checked before it, and nothing else reads it. */
  agentStartedLater?: TuiAgent
  /** Transient intent: this create will be followed by an agent chat surface. */
  promisedAgentChat?: boolean
  /** Keys the host's in-progress creation; minted when the caller sends none. */
  creationId?: string
  /** Main-internal launch registration before catalog notification or activation. */
  onWorkspaceCreated?: (worktreeId: string) => void
  /** Main-internal: a local create failed before registration but left files or a branch behind. */
  onUnregisteredCheckoutLeft?: (worktreeId: string) => void
  /** Main-internal: a local create failed before registration and a branch, or something at its path, may remain. */
  onUnregisteredBranchLeft?: () => void
  startupAgent?: TuiAgent
  terminalImageViewerSupported?: boolean
  startupSessionOptions?: Readonly<Record<string, SessionOptionValue>>
  startupLaunchPreferences?: AgentLaunchPreferences
  startupPrompt?: string
  /** Main-only: caller delivers any uncarried startupPrompt through a compatible typed line and receives delivery status. */
  onStartupPromptCarry?: (carried: boolean) => void
  /** Main-only: keep startupPrompt on the full launch line at any size; onStartupPromptCarry still reports one the plan cannot carry. */
  startupPromptCarry?: 'force-line'
  /** Recheck the original model and account if the launch must rebuild its startup. */
  onStartupModelEnv?: (env: Readonly<Record<string, string>>) => void
  /** Main-only completed startup creation; never projected onto the worktree RPC result. */
  onStartupTerminalCreated?: (terminal: RuntimeTerminalCreate) => void
  /** Per-launch inputs used when `startupAgent` is the created terminal surface. */
  startupAgentArgs?: string | null
  /** Main-internal: an automation's saved extras, merged over the startup agent's arguments. */
  startupExtraAgentArgs?: string
  /** Main-internal: Orca, not a user, types into the startup agent once it starts. */
  startupSuppressUpdatePrompt?: boolean
  /** Main-internal: the startup terminal's tab title, such as an automation run's. */
  startupTitle?: string
  startupCwd?: string
  /** The surface behind a host-built startup agent (`startupAgent` or `startupDraft`). */
  startupLaunchSource?: string
  /** A caller-minted `tabId:leafId` for the startup terminal's pane. */
  startupPaneKey?: string
  /** Account routing env merged over the startup agent's own env. */
  startupAccountEnv?: Record<string, string>
  pendingFirstAgentMessageRename?: boolean
  automationProvenance?: AutomationWorkspaceProvenance
  /** Host-only opt-in for user-initiated offline creates to use the remote base's named local branch; never sent over wire. */
  allowLocalBaseFallback?: boolean
  cliProvenance?: CliWorkspaceProvenance
  orchestrationProvenance?: OrchestrationWorkspaceProvenance
  creatorProvenance?: Worktree['creatorProvenance']
  botOwner?: WorkspaceBotOwner
  startup?: WorktreeStartupLaunch
  startupDraft?: string
  /** Reuse the launch-selected draft agent without changing caller-requested createdWithAgent. */
  startupDraftAgent?: TuiAgent
  startupDraftPaste?: WorktreeStartupDraftPaste
  lineage?: {
    parentWorkspace?: string
    parentWorkspaceOrigin?: 'manual'
    envParentWorkspace?: string
    parentWorktree?: string
    /** path: and name: in parentWorktree may name a folder workspace. */
    matchFolderWorkspaces?: true
    crossStoreParent?: CrossStoreParentRef
    crossStoreParentInferredFrom?: CrossStoreInferredSource
    cwdParentWorktree?: string
    cwdParentAmbiguous?: true
    noParent?: boolean
    callerTerminalHandle?: string
    /** The creating agent session's Orca id; only the host that runs it can resolve it. */
    callerAgentSessionId?: string
    comment?: string
    orchestrationContext?: {
      parentWorktreeId?: string
      orchestrationRunId?: string
      taskId?: string
      coordinatorHandle?: string
    }
  }
}

export type RuntimeLocalWorktreeCreateCandidate = {
  effectiveRequestedName: string
  requestedDisplayName?: string
  displayNameKind: CreateWorktreeArgs['displayNameKind']
  effectiveSanitizedName: string
  branchName: string
  checkoutExistingBranch: boolean
  worktreePath: string
}
