import type { ApprovalCoordinator } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-coordinator-approval-hold'
import type { TargetAccount } from '../launch/structured-agent-account-route'
import type { StructuredAgentLaunchSources } from '../launch/structured-agent-launch-composition'
import type { SessionEnvResolver } from '../launch/structured-session-env-resolver'
import type { PiExtensionPolicy } from '../../../pi/rpc/launch/pi-chat-roster'
import type { TeammateHomeBots } from '../records/agent-session-record-home-names'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import type { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import type { StructuredAgentSessionHostDeps } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { AgentSessionAccountKind } from '../../../../shared/agent-session/failures/agent-session-availability'
import type { StructuredAgentSessionTransportOverrides } from './structured-agent-session-transport-overrides'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { CodexPreparedLaunchAccount } from '../../../codex/structured/launch/codex-structured-launch-account'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAttentionMobileDelivery } from '../lifecycle/structured-agent-session-mobile-attention'
import type {
  resolveStructuredAgentCommand,
  StructuredAgentCommand,
  StructuredAgentCommandSettings
} from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import type { NativeChatShellEnvironmentPolicy } from '../../../../shared/native-chat/settings/native-chat-shell-environment'
import type { ClaudeStructuredAuthPolicy } from '../../../claude-accounts/runtime-auth/claude-structured-auth-policy'
import type { RuntimeAgentAccountHomeResolver } from '../model-catalog/structured-agent-model-catalog-wiring'
import type { ClaudeCliFlagSupport } from '../../../claude/cli-capabilities/claude-cli-flag-support'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionTurnCompletionEvent } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { LinkedSkills } from '../../../native-chat/native-chat-skill-roots'
import type { ClaudeStructuredSessionAdapterDeps } from '../../../claude/structured/claude-structured-session-state'
import type { StructuredChatWorkspaceTrust } from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import type { SidecarPromptSuggestionRunInput } from '../../../native-chat/prompt-suggestions/prompt-suggestion-sidecar-runner'

export type StructuredAgentSessionRuntimeDeps = StructuredAgentSessionTransportOverrides & {
  /** Host state root. The record store and the journal database both hang off it. */
  stateDirectory: string
  owedItemAttachmentUploads?: (
    stateDirectory: string,
    root: string
  ) => Promise<ReadonlySet<string> | null>
  legacySessionTabIds?: readonly string[]
  /** The bots whose share rows title teammates' Homes in the record store. */
  teammateHomeBots: TeammateHomeBots
  /** Execution host this runtime *is*. A record pinned elsewhere is not ours to
   *  probe and not ours to spawn for. */
  hostId: string
  /** Key id this host's claims are minted under. */
  claimKeyId: string
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  /** See `StructuredAgentLaunchSources.awaitHostAccount`. */
  awaitHostAccount?: () => Promise<void>
  createWorkspacePathResolver?: () => (workspaceId: string) => Promise<string | null>
  resolveCodexCommand?: (options?: {
    pathEnv?: string | null
    homePath?: string
    signal?: AbortSignal
  }) => Promise<StructuredAgentCommand> | StructuredAgentCommand
  resolveClaudeCommand?: (options?: {
    pathEnv?: string | null
    homePath?: string
    signal?: AbortSignal
  }) => Promise<StructuredAgentCommand> | StructuredAgentCommand
  /** Which version-gated flags a Claude CLI takes; absent never passes one. */
  claudeCliFlags?: ClaudeCliFlagSupport
  /** Gives each chat a scratch folder and the visuals skill that teaches it, and sweeps folders
   *  whose chat is gone. Wired by the real hosts only, so a test runtime never loads the bundled
   *  skill. */
  nativeChatVisuals?: {
    /** Read this host's preference when a chat starts a provider process. */
    isEnabled: () => boolean
  }
  /** This host's opt-in to Claude's Artifact tool in Claude chats, read at each Claude process start. */
  nativeChatClaudeArtifactTool?: () => boolean
  /** This host's opt-in to background compaction while an agent works where supported. */
  nativeChatBackgroundCompaction?: () => boolean
  /** How this host delivers Pi Chat subagent status. */
  piExtensionPolicy?: () => PiExtensionPolicy
  /** This host's preference for agents' suggested next prompts, read when a chat starts one. */
  nativeChatPromptSuggestions?: () => boolean
  /** Opt-in sidecar prompt suggestions for ACP and other non-native structured agents. */
  sidecarPromptSuggestions?: {
    isEnabled: () => boolean
    getSettings: () => SidecarPromptSuggestionRunInput['settings']
    onSettingsChanged?: (listener: () => void) => (() => void) | void
    getAgentEnvResolvers?: () => SidecarPromptSuggestionRunInput['agentEnvResolvers']
  }
  /** This host's opt-in to Codex chats sharing capped app-servers, read when a chat starts one. */
  sharedCodexServers?: () => boolean
  /** This desktop's current Codex selection is the real System Default, read without side effects. */
  codexSystemDefaultHomeSelected?: () => boolean
  bindClaudeRateLimits?: ClaudeStructuredSessionAdapterDeps['bindAccountRateLimits']
  /** Required, and asserted at install time — saved Arguments must never be silently omitted. */
  resolveLaunchArgs: (provider: AgentSessionRecord['provider']) => Promise<string[]> | string[]
  /** Required, and asserted at install time — an absent policy must not degrade to a guess. */
  resolveClaudeAuthPolicy: () => Promise<ClaudeStructuredAuthPolicy> | ClaudeStructuredAuthPolicy
  assertQueuedMessageAllowed?: StructuredAgentSessionHostDeps['assertQueuedMessageAllowed']
  chatPaused?: StructuredAgentSessionHostDeps['chatPaused']
  restartContinued?: StructuredAgentSessionHostDeps['restartContinued']
  usageLimitAutoContinue?: StructuredAgentSessionHostDeps['usageLimitAutoContinue']
  isWorkspaceGone?: StructuredAgentSessionHostDeps['isWorkspaceGone']
  idleSweep?: StructuredAgentSessionHostDeps['idleSweep']
  idleCompaction?: StructuredAgentSessionHostDeps['idleCompaction']
  /** What a chat saved before its agent had modes ran with; fills that chat's mode once. */
  resolveAgentFullAccess?: (agent: string) => boolean
  /** The user's per-agent environment overlay from settings, laid over every agent's base env. */
  resolveAgentLaunchEnv?: (agent: string) => Record<string, string>
  /** Optional per-session env defaults (e.g. Project envVars & granted secrets for a Bot). */
  resolveSessionEnv?: SessionEnvResolver
  /** The settings a per-agent Command override is read from, for the same agents. */
  resolveAgentCommandSettings?: () => StructuredAgentCommandSettings
  /** A saved agent copy's launch setup for `agent`; null when this host has no such copy. */
  resolveAgentCopyLaunch?: (agent: string, copyId: string) => StructuredAgentCopyLaunch | null
  /** See `StructuredAgentLaunchSources.resolveInstructions`. */
  resolveSessionInstructions?: (
    record: AgentSessionRecord,
    launchDirectory: string,
    linkedSkills: string | null,
    eachStart: boolean
  ) => Promise<string | null>
  /** See `StructuredAgentLaunchSources.readOnlySession`. */
  readOnlySession?: (sessionId: string) => ReadOnlySessionMode | null
  /** See `StructuredAgentLaunchSources.suggestFromLook`. */
  suggestFromLook?: StructuredAgentLaunchSources['suggestFromLook']
  /** See `StructuredAgentLaunchSources.prepareLaunch`. */
  prepareSessionLaunch?: (record: AgentSessionRecord, launchDirectory: string) => Promise<void>
  /** See `StructuredAgentLaunchSources.resolveToolServers`. */
  resolveSessionToolServers?: (
    record: AgentSessionRecord,
    launchDirectory: string,
    relays: boolean,
    spawnToken?: string
  ) => Promise<SessionMcpTools>
  /** See `StructuredAgentLaunchSources.resolveLinkedSkills`. */
  resolveSessionLinkedSkills?: (record: AgentSessionRecord) => Promise<LinkedSkills>
  /** See `StructuredAgentLaunchSources.resolveOwnSkills`. */
  resolveSessionOwnSkills?: (record: AgentSessionRecord) => Promise<readonly string[]>
  /** The chat's bot folder brought up to date, as a launch would load it, with no launch
   *  bookkeeping; rejects when it can't be. A resting chat's `/` probe loads the same root. */
  prepareSessionLinkedSkills?: (record: AgentSessionRecord) => Promise<LinkedSkills>
  /** See `StructuredAgentLaunchSources.reportLinkedSkills`. */
  reportSessionLinkedSkills?: (sessionId: string, linkedSkills: string | null) => void
  /** See `StructuredAgentSessionHostDeps.quietTurnEnd`. */
  quietTurnEnd?: StructuredAgentSessionHostDeps['quietTurnEnd']
  /** See `StructuredAgentSessionHostDeps.isBotHome`. */
  isBotHome?: StructuredAgentSessionHostDeps['isBotHome']
  /** See `StructuredAgentSessionHostDeps.teammateListsChat`. */
  teammateListsChat?: StructuredAgentSessionHostDeps['teammateListsChat']
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  /** Which login-shell variables Codex and Claude children inherit; absent inherits all. */
  resolveShellEnvironmentPolicy?: () => NativeChatShellEnvironmentPolicy
  /** Where every failure the runtime and its host carry on past is reported. Required, so no path
   *  can drop one: the desktop and headless hosts both pass the trace-file logger. */
  logger: StructuredAgentSessionLogger
  /** Every structured-session status projection, for host-side reactions such as the first-work
   *  workspace rename that CLI agents get from their hooks. */
  onSessionStatusChanged?: StructuredAgentSessionHostDeps['onSessionStatusChanged']
  onSessionAtRest?: StructuredAgentSessionHostDeps['onSessionAtRest']
  bindWorkerRuntime?: StructuredAgentSessionHostDeps['bindWorkerRuntime']
  readWorkerDockPresence?: StructuredAgentSessionHostDeps['readWorkerDockPresence']
  sessionMembershipCurrent?: StructuredAgentSessionHostDeps['sessionMembershipCurrent']
  conversationNaming?: StructuredAgentSessionHostDeps['conversationNaming']
  /** See `StructuredAgentSessionHostDeps.turnContext`. */
  turnContext?: StructuredAgentSessionHostDeps['turnContext']
  /** See `StructuredAgentSessionHostDeps.hasOpenDispatch`. */
  hasOpenDispatch?: StructuredAgentSessionHostDeps['hasOpenDispatch']
  /** Whether a chat currently holds an active orchestration worker dispatch (owned or reused). */
  hasActiveWorkerDispatch?: (sessionId: string) => boolean
  /** See `StructuredAgentSessionHostDeps.autoVersionFallback`. */
  autoVersionFallback?: StructuredAgentSessionHostDeps['autoVersionFallback']
  /** See `StructuredAgentSessionHostDeps.queuedAgentMessageOwed`. */
  queuedAgentMessageOwed?: StructuredAgentSessionHostDeps['queuedAgentMessageOwed']
  resolveCodexAccountKind?: (home: string) => AgentSessionAccountKind | undefined
  /** Launch prep's sync for a probed home; see `CodexModelCatalogProbeDeps.prepareHome`. */
  prepareCodexCatalogProbeHome?: (homePath: string) => boolean | void | Promise<boolean | void>
  /** Selected managed Codex account home for non-Codex chat spawns; null leaves CODEX_HOME untouched. */
  prepareSelectedCodexHomeForChat?: () => Promise<string | null>
  /** See `StructuredAgentSessionHostDeps.onMessageAdmitted`. */
  onMessageAdmitted?: StructuredAgentSessionHostDeps['onMessageAdmitted']
  onSessionTabsChanged?: () => void
  botWorkspaceCheck?: () => (location: AgentSessionRecord['location']) => boolean
  /** See `StructuredAgentSessionHostDeps.onSessionTabHidden`. */
  onSessionTabHidden?: StructuredAgentSessionHostDeps['onSessionTabHidden']
  /** See `StructuredAgentSessionHostDeps.onPermissionPicked`. */
  onPermissionPicked?: StructuredAgentSessionHostDeps['onPermissionPicked']
  assertNoTerminalWriter?: StructuredAgentSessionHostDeps['assertNoTerminalWriter']
  /** Host-owned phone delivery and reconciliation from the current journal projection. */
  attentionDelivery?: StructuredAttentionMobileDelivery
  /** Every live turn completion and pending prompt, with the host's status at that edge. */
  createTurnAttention?: () => {
    onTurnAttention: (
      event: AgentSessionTurnCompletionEvent,
      readStatus: (sessionId: string) => AgentSessionStatusSummary | undefined
    ) => void | Promise<ApprovalCoordinator | null>
    start: () => void
    stop: () => void
  }
  /** The account home a structured launch would pin right now, for catalog
   *  reads with no session record. Absent disables the catalog surface. */
  resolveAgentAccountHome?: RuntimeAgentAccountHomeResolver
  openCodeProfileStatus?: StructuredAgentSessionHostDeps['openCodeProfileStatus']
  resolveSwitchAccountHome?: StructuredAgentSessionHostDeps['resolveSwitchAccountHome']
  canSwitchAntigravityAccount?: StructuredAgentSessionHostDeps['canSwitchAntigravityAccount']
  /** See `StructuredAgentSessionHostDeps.launchAccountHome`. */
  launchAccountHome?: StructuredAgentSessionHostDeps['launchAccountHome']
  /** See `StructuredAgentSessionHostDeps.launchTools`. */
  launchTools?: StructuredAgentSessionHostDeps['launchTools']
  /** This host's folder-trust choices for a Claude chat's start; absent writes no trust. */
  workspaceTrust?: StructuredChatWorkspaceTrust
  /** That account home, prepared for a start of `record` in `launchDirectory`. */
  prepareLaunchAccountHome?: (
    record: AgentSessionRecord,
    launchDirectory: string,
    accountFence?: AgentSessionAccountHome,
    targetAccount?: TargetAccount
  ) => Promise<AgentSessionAccountHome | CodexPreparedLaunchAccount | null>
} & Pick<
    StructuredAgentSessionHostDeps,
    | 'onRequestFailure'
    | 'onKeptAgentGone'
    | 'onIdleProviderDeath'
    | 'onUserClosedProvider'
    | 'onProviderSwitched'
    | 'onContextCleared'
    | 'resolveDefaultTargetSelection'
    | 'configuredPermissionMode'
    | 'statusSink'
  >

/** What a chat that runs as an agent copy starts with in place of its agent's own settings. */
export type StructuredAgentCopyLaunch = {
  launchEnv: Record<string, string>
  commandSettings: StructuredAgentCommandSettings
  launchArgs: string[]
  /** The copy's program, resolved as the agent's own Command setting is. */
  resolveCommand: (
    options?: Parameters<typeof resolveStructuredAgentCommand>[2]
  ) => Promise<StructuredAgentCommand> | StructuredAgentCommand
}
