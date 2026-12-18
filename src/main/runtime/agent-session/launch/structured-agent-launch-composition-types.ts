import type { BotActionRules } from '../../../../shared/bots/bot-action-rules'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import type { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import type * as nativeChatVisualsDelivery from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import type { LinkedSkills } from '../../../native-chat/native-chat-skill-roots'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'

/** Where a launch's shared inputs come from. */
export type StructuredAgentLaunchSources = {
  store: Pick<
    AgentSessionRecordStore,
    'selectWritableRecord' | 'requireWritableRecord' | 'pinLaunchDirectory'
  >
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  resolveBaseEnvironment: () => Promise<Record<string, string>>
  /** The base environment with the user's overlay for `agent` laid over it. */
  resolveAgentEnvironment: (agent: string) => Promise<Record<string, string>>
  resolveAgentLaunchEnv?: (agent: string) => Record<string, string>
  resolveSessionEnv?: (record: AgentSessionRecord) => Promise<Record<string, string>>
  /** Selected managed Codex account home for non-Codex chat spawns; null leaves CODEX_HOME untouched. */
  prepareSelectedCodexHomeForChat?: () => Promise<string | null>
  logger?: Pick<StructuredAgentSessionLogger, 'warn'>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  prepareVisuals?: nativeChatVisualsDelivery.PrepareNativeChatVisuals
  /** Standing instructions the agent's own system prompt carries for this session; null adds none. */
  resolveInstructions?: (
    record: AgentSessionRecord,
    launchDirectory: string,
    /** How to use the linked projects' skills, as `linkedSkillsSection` writes it; null for none. */
    linkedSkills: string | null,
    /** See `StructuredAgentDefinition.instructionsEachStart`. */
    eachStart: boolean
  ) => Promise<string | null>
  /** Rereads the base environment after a lookup that started at `askedAt` found no program in
   *  it; absent never retries. */
  refreshAfterMissingProgram?: (askedAt: number) => Promise<void>
  /** How a session may only read (a bot's look-around or tidy-up); absent or null: it isn't. */
  readOnlySession?: (sessionId: string) => ReadOnlySessionMode | null
  /** A bot chat's action rules, read live at each tool call; null for any other session. */
  botActionRules?: BotActionRulesOf
  /** Work every launch of this session waits for, read-only ones too; a rejection stops the launch. */
  prepareLaunch?: (record: AgentSessionRecord, launchDirectory: string) => Promise<void>
  /** The MCP servers Topo adds to the session: a bot's own, and the host's list; absent adds none. */
  resolveToolServers?: (
    record: AgentSessionRecord,
    launchDirectory: string,
    /** The launch's agent runs under the terminal daemon, so its tools may reach a daemon front. */
    relays: boolean,
    spawnToken?: string
  ) => Promise<SessionMcpTools>
  /** A bot's linked-skills folder and the projects in it, scanned for this launch; absent: none. */
  resolveLinkedSkills?: (record: AgentSessionRecord) => Promise<LinkedSkills>
  /** A bot's own skill folders (skills/<name> in its home), for an agent to load directly; absent: none. */
  resolveOwnSkills?: (record: AgentSessionRecord) => Promise<readonly string[]>
  /** The agent loaded fewer linked skills than its instructions said; this section replaces it. */
  reportLinkedSkills?: (sessionId: string, linkedSkills: string | null) => void
}

/** Resolve each input lazily once in agent-defined order; refusals before directory reads leave floating records unpinned. */
/** A bot chat's action rules as a live read, or null when the record is no bot's chat. */
export type BotActionRulesOf = (
  record: AgentSessionRecord
) => (() => BotActionRules | undefined) | null

export type StructuredAgentLaunchBasis = {
  /** Exists, belongs to this agent, runs on this host, and pins what this agent drives. */
  record: AgentSessionRecord
  start?: StructuredLaunchRequest['start']
  launchDirectory(): Promise<string>
  baseEnvironment(): Promise<Record<string, string>>
  /** The user's overlay for this agent; empty when none. */
  launchEnv(): Record<string, string>
  /** The base environment with the user's overlay laid over it. */
  environment(): Promise<Record<string, string>>
  /** Null when the chat gets no visuals. */
  visuals(): Promise<nativeChatVisualsDelivery.NativeChatVisualsLaunch | null>
  /** Null when there are none. A resumed conversation keeps the ones it started with, in both agents. */
  instructions(linkedSkills?: string | null): Promise<string | null>
  /** The MCP servers Topo adds (a bot's own and the host's list); none for a read-only session.
   *  `relays`: the part starts this launch's agent under the terminal daemon; the first call decides. */
  toolServers(relays?: boolean): Promise<SessionMcpTools>
  /** The bot's linked-skills folder the chat loads beside the agent's own; none for any other chat. */
  linkedSkills(): Promise<LinkedSkills>
  /** The bot's own skill folders; none for any other chat. */
  ownSkills(): Promise<readonly string[]>
  /** After launch, when the agent turned the linked skill roots down. */
  linkedSkillsRefused(linkedSkills: string | null): void
  commandSettings(): StructuredAgentCommandSettings
  /** After a missing program, refresh both environment reads together; absent means no retry. */
  refreshAfterMissingProgram?: (askedAt: number) => Promise<void>
  /** The permission mode the host decided this start runs with; absent asks. */
  permissionMode?: AgentChatPermissionChoice
  /** The session may only read: the agent's part adds its own enforcement of this mode. */
  readOnly: ReadOnlySessionMode | null
  /** The bot's rules for actions it takes on its own, read live; null when it is no bot's chat. */
  actionRules?: (() => BotActionRules | undefined) | null
  /** The run needs no tools (`toolFreeSession`): it gets no skills either, and a part that can't
   *  turn tools off refuses every request and stops the run at its first tool call. */
  toolFree: boolean
}

export type StructuredLaunchRequest = {
  identity: AgentSessionJournalIdentity
  /** The reservation's token, which the seal hands the child. */
  spawnToken: string
  start?: { startedFor: string | undefined; passive: boolean; current: () => boolean }
  permissionMode?: AgentChatPermissionChoice
}

/** What the composition sets on a launch; an agent's part never does. */
type ComposedLaunchFields = 'cwd' | 'env' | 'envToDelete' | 'commandEnv'

export type StructuredAgentLaunchPart<L> = {
  launch: Omit<L, ComposedLaunchFields>
  /** The agent's environment, before the seal names the child. */
  env: Record<string, string>
  /** Agent-specific inherited keys to strip; composition adds the shared pane-identity keys. */
  inheritedEnvToDelete: readonly string[]
  /** See `sealStructuredSessionChild`. */
  cliRuntimeCommand?: string
  /** Added to the commands' environment (`SealedStructuredSessionChild.commandEnv`); the seal's identity wins. */
  commandEnv?: Readonly<Record<string, string>>
}

/** An agent's own part of a launch; it sees the session, never the spawn token. */
export type StructuredAgentLaunchPartResolver<L> = (
  basis: StructuredAgentLaunchBasis,
  identity: AgentSessionJournalIdentity
) => Promise<StructuredAgentLaunchPart<L>>

export type ComposedStructuredLaunch<L> = Omit<L, ComposedLaunchFields> & {
  cwd: string
  env: Record<string, string>
  envToDelete: string[]
  /** See `SealedStructuredSessionChild`; absent from a read, which seals no child. */
  commandEnv?: Record<string, string>
}

/** The child to spawn, sealed with the reservation's token. */
export type StructuredAgentLaunchResolver<L> = (
  request: StructuredLaunchRequest
) => Promise<ComposedStructuredLaunch<L>>

/** The same launch for a read that starts no child: the agent's own env, unsealed. */
export type StructuredAgentLaunchReader<L> = (
  identity: AgentSessionJournalIdentity
) => Promise<ComposedStructuredLaunch<L>>
