import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AcpHistoryTurnIdentity } from '../history/acp-history-replay'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { AcpAccountBinding } from './acp-account-binding'
import type { AgentChatPermissionMode } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { ManagedRuntime } from '../../node-runtime/managed-runtime-release'
import type { AgentCliMinimumVersionPolicy } from '../../agent-launch/preflight/agent-cli-minimum-version'
import type { AcpSkillRootsLoader } from './acp-skill-roots'
import type { AcpInstructionsDelivery } from './acp-instructions'
import type { StructuredAgentCommand } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type * as cliConversations from '../../native-chat/conversation-adoption/structured-agent-cli-conversations'

import type { StructuredAgentSessionGoneRun } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import type { AcpSignInWatch } from '../process/acp-agent-connection'
import type { AcpLaunchGate } from './acp-launch-gate'
import type { SharedToolProcessConfig } from '../../runtime/agent-session/environment/shared-tool-process-session-env'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type * as discoveryPolicy from '../discovery/acp-model-discovery-policy'
import type { AcpStructuredLaunch, AcpToolFreeStore } from './acp-structured-launch-resolution'
import type * as acpProtocol from '../generated/acp-protocol.generated'
import type {
  AcpChildSessionObserverFactory,
  AcpTurnRetryObserverFactory
} from './acp-launch-observers'
import type { AcpAuthErrorClassifier } from './acp-auth-error-classifier'
import type { AcpConversationBackend } from './acp-conversation-backend-contract'

type AcpAuthObservedLaunch = Pick<AcpStructuredLaunch, 'antigravityChatAuth'> &
  Partial<Pick<AcpStructuredLaunch, 'command' | 'env' | 'envToDelete' | 'defaultEnv'>> & {
    prefixArgs?: readonly string[]
  }

export type AcpSessionCompactionRun = {
  launch: Pick<AcpStructuredLaunch, 'command' | 'prefixArgs' | 'env' | 'envToDelete'>
  /** The session's folder on the agent's host. */
  cwd: string
  sessionId: string
  signal: AbortSignal
}

/** Per-chat session store fields carried on an ACP launch across preparation and spawn refresh. */
export type AcpSessionStoreLaunchFields = {
  sessionId?: string
  dataDirectory?: string
  preparedDirectLoginRevision?: number
  sessionStoreArgs?: readonly string[]
  commitSessionMigration?: () => Promise<void>
  discardSessionMigration?: () => Promise<void>
}

export type {
  AcpConversationBackend,
  AcpConversationBackendLaunch,
  AcpConversationBackendReplacementDetail,
  AcpConversationBackendReplacementReason
} from './acp-conversation-backend-contract'

/** Where preparation left a login several saved accounts share (`AcpLaunchAccount`): `key` is the
 *  account the launch runs on, `target` the selection it prepared for, `failure` why they differ. */
export type AcpPreparedLogin = { key: string; target: string; failure?: string }
/** `foreign`: the launch runs on another home or credential store than the login saved accounts
 *  swap, so none names its login and no switch moves it. */
export type AcpPreparedAccount = AcpPreparedLogin | { foreign: true }

export type AcpSharedServerRetireScope =
  | 'direct'
  | 'all'
  | 'auth'
  | { accountKey: string }
  | { exceptAccountKey: string }

/** Whether a process login identity falls under a login-invalidation retirement scope. */
export function matchesSharedServerRetireIdentity(
  accountKey: string | undefined,
  hasLoginRevision: boolean,
  scope: AcpSharedServerRetireScope
): boolean {
  if (scope === 'auth') {
    return true
  }
  if (scope === 'direct') {
    return hasLoginRevision
  }
  if (scope === 'all') {
    return accountKey !== undefined || hasLoginRevision
  }
  if ('accountKey' in scope) {
    return accountKey === scope.accountKey
  }
  return (accountKey !== undefined || hasLoginRevision) && accountKey !== scope.exceptAccountKey
}

export type AcpSharedServerArgsResolver = (input: {
  command: string
  prefixArgs: readonly string[]
  args: readonly string[]
  env: Readonly<Record<string, string>>
  cwd?: string
  signal?: AbortSignal
}) => Promise<readonly string[]> | readonly string[]

/** Opaque saved-account keys, where several share one login. A launch records the account its
 *  preparation left the login on (`AcpPreparedAccount`), else `current()` as it spawns. */
export type AcpLaunchAccount = {
  atLaunch(): Promise<string>
  /** The selected account; null until known. */
  current(): string | null
  /** What a running child should match: the selection, or null while moving to it is known to fail. */
  target(): string | null
  /** False for a launch that signs in some other way (a key, gcloud), which no saved account names. */
  usedBy?(launch: { antigravityChatAuth?: AntigravityChatAuthConfig }): boolean
  /** Billing/auth identity stored on `launchedAccount.accountId` for usage-limit attribution. */
  launchedId?(
    launch: { antigravityChatAuth?: AntigravityChatAuthConfig; spec: AcpLaunchSpec },
    accountKey: string | undefined
  ): string | undefined
  /** A chat's process spawned on `key` (none: on a login no saved account names); `prepared` when
   *  its preparation said so. */
  spawned?(
    process: { onExit(listener: () => void): void },
    chat: { sessionId: string; key?: string; prepared?: AcpPreparedLogin }
  ): void
  /** Monotonic revision for out-of-band direct logins when no saved account is selected. */
  directLoginRevision?(): number
  /** Notifies when pooled shared servers holding a stale login should retire immediately. */
  onSharedServersRetire?(listener: (scope: AcpSharedServerRetireScope) => void): () => void
}

/** A chat whose agent the terminal host kept running when its launch resolved; `only`: the launch
 *  couldn't resolve its program or prepare its login, so only that agent's reattach may go on. */
export type AcpKeptLaunch = 'running' | 'only'

export type AcpLaunchSpec = AcpToolFreeStore & {
  agent: string
  /** Display name for dynamic/custom ACP agents not listed in TUI_AGENT_DISPLAY_NAMES. */
  displayName?: string
  /** Optional HTTPS URL or compact SVG data URL advertised for dynamic/custom ACP agents. */
  iconUrl?: string
  /** True when `iconUrl` is a monochrome dark-on-transparent mark that should invert in dark theme. */
  iconMonochrome?: true
  /** True for user- or plugin-defined custom ACP connectors. */
  custom?: true
  command: string
  /** Specializes the launch spec for the resolved binary (for example, an app-bundled CLI build). */
  specForCommand?(command: string, prefixArgs?: readonly string[]): AcpLaunchSpec
  /** The terminal agent's Command setting may name a different program than this chat server. */
  ignoreAgentCommandSetting?: true
  /** Drops Command setting arguments only the terminal agent takes. */
  commandSettingArgs?(prefixArgs: readonly string[]): string[]
  /** `model` is the chat's saved model, passed only to specs that launch with it; `additionalDirs`
   *  are per-chat directories (such as the visuals scratch folder) granted on per-chat processes. */
  args(input: {
    fullAccess: boolean
    pluginDirs: readonly string[]
    additionalDirs?: readonly string[]
    model?: string
  }): string[]
  /** Filters user `agentDefaultArgs` down to flags compatible with this ACP server subcommand. */
  userLaunchArgs?(
    tokens: readonly string[],
    env: Readonly<Record<string, string>>,
    cwd?: string
  ): string[]
  /** Whether `permissionMode === 'own'` launches with full-access flags per the agent's own config. */
  ownPermissionGrantsFullAccess?(env: Readonly<Record<string, string>>): Promise<boolean>
  /** The model (name or id) the agent's own settings start it on, which its ACP server does not
   *  apply to a new session. */
  configuredModel?(
    env: Readonly<Record<string, string>>,
    antigravityChatAuth?: AntigravityChatAuthConfig
  ): Promise<string | undefined>
  /** `configuredModel` can include an effort, which a chat that picked only that model inherits. */
  configuredModelNamesEffort?: true
  /** The ACP model option cannot name every selection the CLI resolves, so the launch line carries it. */
  launchesWithModel?: true
  /** Applied after the account and user environment. */
  env: Readonly<Record<string, string>>
  /** Per-launch environment resolved after the command is chosen (for example, an app-bundled
   *  CLI's desktop auth file). Applied after `spec.env`; callbacks must preserve explicit user overrides. */
  resolveEnv?(input: {
    command: string
    prefixArgs: readonly string[]
    env: Readonly<Record<string, string>>
    homePath?: string
  }): Promise<Readonly<Record<string, string>> | undefined>
  /** Applied after scrubbing, only when `fullAccess` is granted at launch. Never set on a spec with `sharedServer` or `sharedToolProcess`. */
  fullAccessEnv?: Readonly<Record<string, string>>
  /** Process spawn working directory when the agent process must not start in the session's `cwd`. */
  processCwd?(input: {
    cwd: string
    env: Readonly<Record<string, string | undefined>>
  }): Promise<string> | string
  /** Scrubs inherited Orca plumbing and returns keys to omit entirely; the chat's saved
   *  Antigravity account type keeps the credentials it reads. `launchEnv` is what the user set for
   *  this agent, already laid into `env`. */
  scrubEnvironment?(
    env: Record<string, string>,
    inherited: NodeJS.ProcessEnv,
    antigravityChatAuth?: AntigravityChatAuthConfig,
    launchEnv?: Readonly<Record<string, string>>
  ): string[]
  dialect: AcpDialect
  /** Dialect override when a host-home launch runs under a saved auth method. */
  dialectForAuth?(auth?: AntigravityChatAuthConfig): AcpDialect
  /** Initialize's fixed identity for an agent that needs one; absent sends Orca's. */
  clientInfo?: acpProtocol.Implementation
  loginCommand: readonly string[]
  /** Selects authentication from the execution host's resolved launch inputs. */
  authMethod?(input: {
    advertised: readonly string[]
    antigravityChatAuth?: AntigravityChatAuthConfig
    env: Readonly<Record<string, string>>
  }): string | undefined
  /** Authenticate before opening or resuming a session instead of waiting for -32000. */
  authMethodBeforeSession?: true
  authMethodUnavailableMessage?: string
  /** A valid sign-in output line closes the chat signed out. */
  signIn?: Omit<AcpSignInWatch, 'link'>
  /** Captures the auth/config snapshot at launch or discovery start so late completions cannot
   *  vouch for a config edited while the probe or handshake was in flight. */
  captureAuthSnapshot?(launch: AcpAuthObservedLaunch): Promise<string> | undefined
  /** Called when a session handshake or catalog probe proves this launch is signed in, or when
   *  opening a session fails with `notSignedIn`. */
  onAuthObserved?(
    signedIn: boolean,
    launch: AcpAuthObservedLaunch & { authSnapshot?: Promise<string> }
  ): void
  classifyAuthError?: AcpAuthErrorClassifier
  /** Launches read the account type Orca's Chat saves (its key, gcloud project and settings),
   *  like the managed server's; set for a host program run on Orca's own home for it. */
  readsAntigravityChatAuth?: boolean
  account: AcpAccountBinding
  /** Release floors or a family selector, checked before creation and at every launch. */
  minimumVersions?: AgentCliMinimumVersionPolicy
  /** Arguments before `--version` when the bare flag is slow or not the chat server's version. */
  versionArgs?: readonly string[]
  /** Other tools use this command name too: a file that exits non-zero on `--version` is passed over. */
  refusedVersionIsAnotherProgram?: true
  /** Searched after PATH. */
  installDirectories(input: { env: Readonly<Record<string, string>>; homePath: string }): string[]
  /** A program run through another one, tried only when no command of this name is found. */
  fallbackLaunchCommand?(input: {
    env: Readonly<Record<string, string>>
    homePath: string
  }): Promise<StructuredAgentCommand | null>
  /** Installed only on request, then kept at its pin when it `updatesToPin`; takes precedence over
   *  PATH and excludes `minimumVersions`. */
  managedRuntime?: ManagedRuntime
  /** Agent-enforced modes; Orca does not answer its permission requests. */
  permissionModeConfig?: {
    /** Oldest CLI version whose ACP session advertises this selector; older supported CLIs
     *  fall back to Orca-answered Ask/Full access and refuse `auto` as too old. */
    minimumVersion?: string
    values: { ask: string } & Partial<Record<AgentChatPermissionMode, string>>
    /** `args` grants full access; its session mode can equal another mode's. */
    fullAccessAtLaunch?: true
    /** The modes govern only some requests; under full access Orca answers the rest itself. */
    fullAccessAnswersRequests?: true
    /** A reopen reports the mode the session enforces, so a matching mode is not written again. */
    reopenReportsEnforcedMode?: true
    /** Refuse `auto` with `autoPermissionUnavailable` when the session selector omits it. */
    checkAutoOffered?: true
  }
  /** Enables /compact as a prompt command. */
  compaction?: true
  /** Compacts the idle chat outside ACP, for an agent whose ACP has no compaction. */
  compactSession?: (run: AcpSessionCompactionRun) => Promise<void>
  /** The agent's `/compact` honours text after the command; others would silently drop it. */
  compactionInstructions?: true
  /** Rejects copy arguments that route the CLI away from the copy's store. */
  assertCopyLaunchArgs?: (args: readonly string[], prefixArgs?: readonly string[]) => void
  /** How the agent names each turn its reopen replays, when a reopened chat catches up on the
   *  turns made outside it; absent, the replay is only dropped. */
  historyCatchUp?: AcpHistoryTurnIdentity
  /** Reconciles an at-rest journal with external provider transcript changes on disk (no child). */
  reconcileAtRestHistory?: (input: StructuredAgentSessionGoneRun) => Promise<void>
  forgetAtRestHistory?: (sessionId: string) => void
  modelDiscovery: discoveryPolicy.AcpModelDiscovery
  /** Config files whose edits can change what a listing in `directory` returns; read only when
   *  the model catalog resolves. */
  modelConfigFiles?: discoveryPolicy.AcpModelConfigFiles
  /** Per-model efforts declared in the agent's config files, filling unobserved models without probing. */
  modelConfigEfforts?: discoveryPolicy.AcpModelConfigEfforts
  /** Loads Orca's visuals skill and linked projects' skills; absent loads none. */
  skillRoots?: AcpSkillRootsLoader
  /** The agent's own MCP servers to pass at session open (for agents that omit or skip them in ACP). */
  ownMcpServers?: AcpOwnMcpServersLoader
  /** Deliver synced host-list bridge entries directly at session open and silence the synced file bridges. */
  directBridgedMcp?: true
  /** Why a bot's own tools never reach this agent (its ACP server ignores a session's MCP servers):
   *  its chats start without them and are told so, and its Tools rows show them off. */
  botToolsOff?: string
  /** The agent rejects a session's stdio MCP server whose `command` is not an absolute path, so
   *  Orca sends the path it finds and leaves out a server whose command it can't find;
   *  `'when-refused'` does so only once the agent refused a command as written. */
  absoluteMcpCommands?: true | 'when-refused'
  /** How a session's standing instructions reach the agent's system prompt; absent, a session
   *  with any cannot start. */
  instructions?: AcpInstructionsDelivery
  /** `instructions` leaves a file in the chat's own folder, so Orca never adds any just for visuals. */
  instructionsInWorkspace?: true
  transcriptImport: cliConversations.StructuredAgentTranscriptImport | null
  sessionHistory: cliConversations.StructuredAgentSessionHistory
  /** Multiplexes concurrent chats onto one ACP server process per launch key instead of spawning
   *  overlapping processes against the same conversation store. */
  sharedServer?:
    | true
    | {
        readonly stripArgs?: readonly string[]
        readonly resolveArgs?: AcpSharedServerArgsResolver
        /** Spawn the shared server in a dedicated empty subfolder of its private temp dir instead of `$HOME`. */
        readonly isolatedCwd?: true
      }
  /** Tools run in a process other chats share, which keeps the environment of the chat that
   *  started it, so no chat's process carries caller identity. Each session's tools get theirs from
   *  `publishSessionEnv`; without it, Orca's CLI there refuses to guess one. */
  sharedToolProcess?: SharedToolProcessConfig
  /** Isolate processes whose agent temp files collide. */
  privateTempDirectory?: true
  /** Prefer session/resume even when loading is supported. */
  resumePreference?: 'resume'
  conversationBackend?: AcpConversationBackend
  /** Extra ACP session metadata required by this provider's protocol implementation. */
  sessionMeta?: Readonly<Record<string, unknown>>
  /** Conversation-only configuration, resolved on open (`antigravity.systemPrompt` is sent on new only). */
  resolveSessionMeta?(input: {
    initialized: acpProtocol.InitializeResponse
    cwd: string
    env: Readonly<Record<string, string>>
    signal?: AbortSignal
  }): Promise<Readonly<Record<string, unknown>> | undefined>
  launchGate?: AcpLaunchGate
  /** For an agent whose saved accounts swap one login inside one home, so the home can't tell
   *  which account a child launched on. */
  launchAccount?: AcpLaunchAccount
  /** Writes sessions it cannot delete into the user's own history, so it runs no naming tasks. */
  keepsEverySession?: true
  /** Lets an agent that keeps every session run naming tasks anyway, each on a home of its own in
   *  `folder`, which Orca removes with everything the agent kept there once the task's process
   *  exits. Null runs none for this chat. */
  textTaskHome?(chatHome: AgentSessionAccountHome, folder: string): AcpTextTaskHome | null
  /** A program on the host preferred for new chats; chats whose account home it pins keep it. */
  hostBackend?: AcpHostBackend
  /** Whether Orca may bring an installed `managedRuntime` up to its pin by itself; absent means it may. */
  managedRuntimeUpdatesAllowed?(settings: ManagedCopySettings): boolean
  /** Observes out-of-band child-session state (such as local transcripts or swarm metadata) and
   *  emits extension notifications into the session lane; absent for protocol-only agents. */
  observeChildSessions?: AcpChildSessionObserverFactory
  /** Optional live retry observer for agents that retry internally without ACP status updates. */
  observeTurnRetries?: AcpTurnRetryObserverFactory
  /** Prepares a per-chat session store (such as a derived `--app-data-dir` slot and lazy migration).
   *  Runs during launch preparation and again right before spawn if the account or direct login changed. */
  prepareSessionStore?(input: {
    sessionId: string
    dataDirectory: string
    accountHome?: AgentSessionAccountHome
    env: Readonly<Record<string, string>>
    antigravityChatAuth?: AntigravityChatAuthConfig
    resumeNativeId?: string
    assertCurrent: () => void
  }): Promise<
    | {
        args?: readonly string[]
        commitMigration?: () => Promise<void>
        discardMigration?: () => Promise<void>
      }
    | undefined
  >
  /** Prepares an isolated store for `session/fork` or CLI copy without touching a live chat slot. */
  prepareCopyStore?(input: {
    dataDirectory: string
    sourceSessionId: string
    targetSessionId?: string
    providerSessionId: string
    accountHome?: AgentSessionAccountHome
    env: Readonly<Record<string, string>>
    antigravityChatAuth?: AntigravityChatAuthConfig
    assertCurrent: () => void
  }): Promise<{
    args: readonly string[]
    finalize: (copiedSessionId: string) => Promise<void>
    cleanup: () => Promise<void>
  }>
}

export type {
  AcpChildSessionObserver,
  AcpChildSessionObserverFactory,
  AcpTurnRetryObserver,
  AcpTurnRetryObserverFactory
} from './acp-launch-observers'

/** Reads on the host the agent runs on; a missing or unreadable file contributes none. */
export type AcpOwnMcpServersLoader = (input: {
  cwd: string
  env: Readonly<Record<string, string>>
  version: string | null
}) => Promise<acpProtocol.McpServer[]>

export type ManagedCopySettings = { antigravityServerAutoUpdateEnabled?: boolean }

/** What the host backend weighs: the host program a launch would run, and this host's facts. */
export type AcpHostBackendInput = {
  /** Absolute when the host program resolves; otherwise the bare name nothing answered for. */
  command: string
  prefixArgs?: readonly string[]
  /** True when `command` came from an explicit `agentCmdOverrides` setting rather than stock lookup. */
  explicitCommand?: boolean
  /** Preserved when an explicit Command override failed to resolve, so callers don't report missing install. */
  commandResolutionError?: Error
  env: Record<string, string>
  envToDelete: string[]
  homePath: string
  /** Orca's data folder on this host, where the agent's own account lives. */
  stateDirectory: string
  /** The shell environment before the host program's scrub, for a credential that a launch on
   *  another home keeps. */
  shellEnv?: Readonly<Record<string, string>>
  /** The account type Orca's own Chat signs in with, saved on this host. */
  settings: AcpHostBackendSettings
  /** The question comes from someone using the agent, so it may start the program to answer;
   *  otherwise only what is already known (files, earlier answers) decides. */
  startsProgram: boolean
}

/** See `AcpLaunchSpec.textTaskHome`. */
export type AcpTextTaskHome = {
  home: AgentSessionAccountHome
  spec: AcpLaunchSpec
  /** Read before anything is written to the home; false runs no task, as when the agent could
   *  ask for a login or would sign in differently than the chat. */
  admits(launch: {
    env: Readonly<Record<string, string>>
    envToDelete: readonly string[]
    antigravityChatAuth?: AntigravityChatAuthConfig
  }): Promise<boolean>
}

export type AcpHostBackend = {
  spec: AcpLaunchSpec
  /** Whether chats pinned to `home` run the host program (any of its homes). */
  pins(home: AgentSessionAccountHome): boolean
  /** Whether chats pinned to `home` run on the program's own login, not the saved method. */
  ownLogin?(home: AgentSessionAccountHome): boolean
  /** A chat with no conversation yet launches in what `select` picks now, so a sign-in method
   *  chosen before its first turn applies to it. */
  followsSelectionBeforeFirstTurn?: true
  /** The spec a pinned home launches, when the host program runs differently per home (its own
   *  home, or one Orca owns); absent or null launches `spec`. */
  specFor?(home: AgentSessionAccountHome): AcpLaunchSpec | null
  /** Other specs `specFor` may answer, whose model listings the catalog also weighs. */
  otherSpecs?: readonly AcpLaunchSpec[]
  /** The account home pinning a new chat to `spec`, or null when the host should not run it. It
   *  may pin a program `input.command` didn't find, which the user installs later. */
  select(input: AcpHostBackendInput): Promise<AgentSessionAccountHome | null>
  /** Changes whenever a sign-in that `select` weighs changes, so remembered answers are retired. */
  selectionRevision?(): number
  /** Tells when a fact `select` weighs changes apart from settings and Orca's installs. */
  onSelectionChanged?(listener: () => void): () => void
}

/** The settings a host backend weighs; a change to any of them can change its answers. */
export const ACP_HOST_BACKEND_SETTING_KEYS = [
  'antigravityChatAuth',
  'agentCmdOverrides',
  'agentDefaultEnv'
] as const
export type AcpHostBackendSettings = Partial<
  Pick<GlobalSettings, (typeof ACP_HOST_BACKEND_SETTING_KEYS)[number]>
>
