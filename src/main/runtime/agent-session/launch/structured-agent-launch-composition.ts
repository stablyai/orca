// Compose shared admission, cwd, environment, visuals and child sealing; agent parts add only agent-specific inputs and never set cwd/sealed env.

import type { StructuredLaunchRequest } from './structured-agent-account-route'
import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { toolFreeSession, type ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import type { SuggestInput, SuggestOutcome } from '../../../bots/look-around/bot-look-around-state'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import * as relayFront from '../../../provider-relay/provider-relay-front-pins'
import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentDefinition } from '../../../native-chat/agent-session-wire/providers/structured-agent-definition'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import * as visuals from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import { resolveAgentSessionLaunchDirectory } from './agent-session-launch-directory'
import { admittedRecord } from './structured-agent-launch-record-admission'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import type { StructuredAgentAdapterContext } from '../installation/structured-agent-runtime-registration-types'
import {
  sealStructuredLaunchChildAsync,
  STRUCTURED_CHILD_ENV_TO_DELETE
} from '../environment/structured-session-child-env'
import { type LinkedSkills, NO_LINKED_SKILLS } from '../../../native-chat/native-chat-skill-roots'
import type { GitHubEnvResolver, SessionEnvResolver } from './structured-session-env-resolver'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'

/** Where a launch's shared inputs come from. */
export type StructuredAgentLaunchSources = {
  store: Pick<
    AgentSessionRecordStore,
    'selectWritableRecord' | 'requireWritableRecord' | 'pinLaunchDirectory'
  >
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  /** Settles once a desktop-managed host has its first account push, or stops waiting for it. */
  awaitHostAccount?: () => Promise<void>
  resolveBaseEnvironment: () => Promise<Record<string, string>>
  /** The base environment with the user's overlay for `agent` laid over it. */
  resolveAgentEnvironment: (agent: string) => Promise<Record<string, string>>
  resolveAgentLaunchEnv?: (agent: string) => Record<string, string>
  resolveSessionEnv?: SessionEnvResolver
  /** What a bot's git and gh need over the sealed child's environment; none for any other chat. */
  resolveGitHubEnv?: GitHubEnvResolver
  /** Selected managed Codex account home for non-Codex chat spawns; null leaves CODEX_HOME untouched. */
  prepareSelectedCodexHomeForChat?: () => Promise<string | null>
  logger?: Pick<StructuredAgentSessionLogger, 'warn'>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  prepareVisuals?: visuals.PrepareNativeChatVisuals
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
  /** Saves a look-around run's suggestion; it refuses any other session. */
  suggestFromLook?: (sessionId: string, input: SuggestInput) => SuggestOutcome
  /** Captures startup-only folder config on real child launches (never `composeStructuredLaunchRead`). */
  captureLaunchStartupConfig?: (record: AgentSessionRecord, spawnToken?: string) => Promise<void>
  /** Work every launch of this session waits for, read-only ones too; a rejection stops the launch. */
  prepareLaunch?: (record: AgentSessionRecord, launchDirectory: string) => Promise<void>
  /** The MCP servers Orca adds to the session: a bot's own, and the host's list; absent adds none. */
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
export type StructuredAgentLaunchBasis = Pick<
  StructuredLaunchRequest,
  'start' | 'accountFence' | 'targetAccount'
> & {
  /** Exists, belongs to this agent, runs on this host, and pins what this agent drives. */
  record: AgentSessionRecord
  launchDirectory(): Promise<string>
  baseEnvironment(): Promise<Record<string, string>>
  /** The user's overlay for this agent; empty when none. */
  launchEnv(): Record<string, string>
  sessionEnv?: StructuredAgentLaunchSources['resolveSessionEnv']
  /** The base environment with the user's overlay laid over it. */
  environment(): Promise<Record<string, string>>
  /** Null when the chat gets no visuals. */
  visuals(): Promise<visuals.NativeChatVisualsLaunch | null>
  /** Null when there are none. A resumed conversation keeps the ones it started with, in both agents. */
  instructions(linkedSkills?: string | null): Promise<string | null>
  /** The MCP servers Orca adds (a bot's own and the host's list); none for a read-only session.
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
  /** Set only for a look-around run: saves its suggestion without a shell. */
  suggest?: (input: SuggestInput) => SuggestOutcome
  /** The run needs no tools (`toolFreeSession`): it gets no skills either, and a part that can't
   *  turn tools off refuses every request and stops the run at its first tool call. */
  toolFree: boolean
}

export type { StructuredLaunchRequest } from './structured-agent-account-route'

/** What the composition sets on a launch; an agent's part never does. */
type ComposedLaunchFields = 'cwd' | 'env' | 'envToDelete' | 'commandEnv'

export type StructuredAgentLaunchPart<L> = {
  launch: Omit<L, ComposedLaunchFields> & { release?: () => Promise<void> }
  /** The agent's environment, before the seal names the child. */
  env: Record<string, string>
  /** Set only where neither `env` nor the project's environment has a value. */
  envDefaults?: Readonly<Record<string, string>>
  /** See `SessionEnvLaunch`. */
  configDir?: string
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
type StructuredAgentLaunchReader<L> = (
  identity: AgentSessionJournalIdentity
) => Promise<ComposedStructuredLaunch<L>>

/** The first call's arguments decide. */
function once<A extends unknown[], T>(read: (...args: A) => T): (...args: A) => T {
  let result: { value: T } | null = null
  return (...args) => (result ??= { value: read(...args) }).value
}

async function composedPart<L>(
  definition: StructuredAgentDefinition,
  sources: StructuredAgentLaunchSources,
  part: StructuredAgentLaunchPartResolver<L>,
  input: Omit<StructuredLaunchRequest, 'spawnToken'> & { spawnToken?: string }
): Promise<
  StructuredAgentLaunchPart<L> & { cwd: string; explicitLaunchEnv: Record<string, string> }
> {
  const { identity, permissionMode, spawnToken, start, accountFence } = input
  const read = spawnToken === undefined
  await sources.awaitHostAccount?.()
  const record = admittedRecord(definition, sources.store, identity.sessionId)
  const launchEnv = once(() => sources.resolveAgentLaunchEnv?.(definition.agent) ?? {})
  const launchDirectory = once(() => resolveAgentSessionLaunchDirectory(sources, record))
  // The launch after one refused its daemon front gets its tools at the app's own address.
  const mayFront = !read && !relayFront.takeProviderRelayFrontRefused(record.sessionId)
  const pin = (front: string | null) =>
    !read && relayFront.pinProviderRelayFront({ chatKey: record.sessionId, spawnToken }, front)
  const readEnvironments = () => ({
    base: once(sources.resolveBaseEnvironment),
    agent: once(() => sources.resolveAgentEnvironment(definition.agent))
  })
  let environments = readEnvironments()
  const refresh = sources.refreshAfterMissingProgram
  const readOnly = sources.readOnlySession?.(record.sessionId) ?? null
  const toolFree = toolFreeSession(readOnly)
  const { suggestFromLook } = sources
  const basis: StructuredAgentLaunchBasis = {
    record,
    start,
    accountFence,
    ...(input.targetAccount ? { targetAccount: input.targetAccount } : {}),
    launchDirectory,
    baseEnvironment: () => environments.base(),
    launchEnv,
    sessionEnv: sources.resolveSessionEnv,
    environment: () => environments.agent(),
    // A read-only session gets no visuals folder, which is a place it could write.
    visuals: once(async () =>
      readOnly ? null : ((await sources.prepareVisuals?.(record.sessionId)) ?? null)
    ),
    // A launch asks once; the section is the first call's.
    instructions: (() => {
      let read: Promise<string | null> | null = null
      return (linkedSkills: string | null = null) =>
        (read ??= (async () =>
          sources.resolveInstructions
            ? sources.resolveInstructions(
                record,
                await launchDirectory(),
                linkedSkills,
                definition.instructionsEachStart
              )
            : linkedSkills)())
    })(),
    // A read-only session gets none: Look around keeps every tool off.
    toolServers: once(async (relays: boolean = false) => {
      const cwd = await launchDirectory()
      const tools =
        readOnly || !sources.resolveToolServers
          ? SessionMcpTools.none
          : await sources.resolveToolServers(record, cwd, relays && mayFront, spawnToken)
      // An agent given a daemon start's tool front may only run under that start.
      pin(tools.front)
      return tools
    }),
    linkedSkills: once(async () =>
      toolFree
        ? NO_LINKED_SKILLS
        : ((await sources.resolveLinkedSkills?.(record)) ?? NO_LINKED_SKILLS)
    ),
    ownSkills: once(async () =>
      toolFree ? [] : ((await sources.resolveOwnSkills?.(record)) ?? [])
    ),
    linkedSkillsRefused: (linkedSkills) =>
      sources.reportLinkedSkills?.(record.sessionId, linkedSkills),
    commandSettings: once(() => sources.resolveCommandSettings?.() ?? {}),
    ...(refresh
      ? {
          refreshAfterMissingProgram: async (askedAt) => {
            await refresh(askedAt)
            environments = readEnvironments()
          }
        }
      : {}),
    // Ask, whatever the chat chose: the agent's part answers its asks from the read-only allow-list.
    ...(readOnly ? { permissionMode: 'ask' as const } : permissionMode ? { permissionMode } : {}),
    readOnly,
    ...(readOnly === 'look-around' && suggestFromLook
      ? { suggest: (input) => suggestFromLook(record.sessionId, input) }
      : {}),
    toolFree
  }
  // A launch that resolves no tools leaves no earlier launch's pin behind.
  pin(null)
  await sources.prepareLaunch?.(record, await launchDirectory())
  const composed = await part(basis, identity)
  return {
    ...composed,
    // Why: applied once here so no agent can opt out of stripping the launching pane's identity.
    inheritedEnvToDelete: [...STRUCTURED_CHILD_ENV_TO_DELETE, ...composed.inheritedEnvToDelete],
    cwd: await basis.launchDirectory(),
    explicitLaunchEnv: launchEnv()
  }
}

export function composeStructuredLaunch<L>(
  definition: StructuredAgentDefinition,
  base: StructuredAgentLaunchSources,
  part: StructuredAgentLaunchPartResolver<L>
): StructuredAgentLaunchResolver<L> {
  return async (input) => {
    const { identity, spawnToken, targetAccount: target } = input
    if (target && (!['claude', 'codex'].includes(definition.agent) || !target.current())) {
      throw launchAccountFencedError()
    }
    const sources =
      target && definition.agent === 'codex' && base.resolveSessionEnv
        ? { ...base, resolveSessionEnv: once(base.resolveSessionEnv) }
        : base
    const resolved = await composedPart(definition, sources, part, input)
    try {
      const record = admittedRecord(definition, sources.store, identity.sessionId)
      await sources.captureLaunchStartupConfig?.(record, spawnToken)
      const sessionEnv = (await sources.resolveSessionEnv?.(record, resolved)) ?? null
      const child = await sealStructuredLaunchChildAsync({
        agent: definition.agent,
        sessionId: identity.sessionId,
        spawnToken,
        env: resolved.env,
        envDefaults: resolved.envDefaults,
        inheritedEnvToDelete: resolved.inheritedEnvToDelete,
        explicitLaunchEnv: resolved.explicitLaunchEnv,
        sessionEnv,
        cliRuntimeCommand: resolved.cliRuntimeCommand,
        prepareSelectedCodexHomeForChat: sources.prepareSelectedCodexHomeForChat,
        logger: sources.logger
      })
      const gitHubEnv = (await sources.resolveGitHubEnv?.(record, child.env)) ?? {}
      admittedRecord(definition, sources.store, identity.sessionId)
      return {
        ...resolved.launch,
        cwd: resolved.cwd,
        env: { ...child.env, ...gitHubEnv },
        envToDelete: child.envToDelete,
        // PATH too: Codex starts each command from the login shell's, which puts the real gh first.
        commandEnv: { ...resolved.commandEnv, ...child.commandEnv, ...gitHubEnv }
      }
    } catch (error) {
      await resolved.launch.release?.().catch(() => undefined)
      throw error
    }
  }
}

export function composeStructuredLaunchRead<L>(
  definition: StructuredAgentDefinition,
  sources: StructuredAgentLaunchSources,
  part: StructuredAgentLaunchPartResolver<L>
): StructuredAgentLaunchReader<L> {
  return async (identity) => {
    const resolved = await composedPart(definition, sources, part, { identity })
    const { launch, cwd, env, inheritedEnvToDelete } = resolved
    admittedRecord(definition, sources.store, identity.sessionId)
    return { ...launch, cwd, env, envToDelete: [...inheritedEnvToDelete] }
  }
}

/** The shared launch inputs of the runtime an agent's adapter is built in. */
export function structuredAgentLaunchSources(
  context: Pick<StructuredAgentAdapterContext, 'deps' | 'store' | 'environment'>
): StructuredAgentLaunchSources {
  const { deps } = context
  return {
    store: context.store,
    resolveWorkspacePath: deps.resolveWorkspacePath,
    ...(deps.awaitHostAccount ? { awaitHostAccount: deps.awaitHostAccount } : {}),
    resolveBaseEnvironment: context.environment.resolveBaseEnvironment,
    resolveAgentEnvironment: context.environment.resolveAgentEnvironment,
    refreshAfterMissingProgram: context.environment.refreshAfterMissingProgram,
    ...(deps.resolveAgentLaunchEnv ? { resolveAgentLaunchEnv: deps.resolveAgentLaunchEnv } : {}),
    ...(deps.resolveSessionEnv ? { resolveSessionEnv: deps.resolveSessionEnv } : {}),
    ...(deps.resolveGitHubEnv ? { resolveGitHubEnv: deps.resolveGitHubEnv } : {}),
    ...(deps.prepareSelectedCodexHomeForChat
      ? { prepareSelectedCodexHomeForChat: deps.prepareSelectedCodexHomeForChat }
      : {}),
    logger: deps.logger,
    ...(deps.resolveAgentCommandSettings
      ? { resolveCommandSettings: deps.resolveAgentCommandSettings }
      : {}),
    ...(deps.resolveSessionInstructions
      ? { resolveInstructions: deps.resolveSessionInstructions }
      : {}),
    ...(deps.readOnlySession ? { readOnlySession: deps.readOnlySession } : {}),
    ...(deps.suggestFromLook ? { suggestFromLook: deps.suggestFromLook } : {}),
    ...(deps.resolveSessionToolServers
      ? { resolveToolServers: deps.resolveSessionToolServers }
      : {}),
    ...(deps.prepareSessionLaunch ? { prepareLaunch: deps.prepareSessionLaunch } : {}),
    ...(deps.launchStartupConfig?.capturePendingLaunch
      ? { captureLaunchStartupConfig: deps.launchStartupConfig.capturePendingLaunch }
      : {}),
    ...(deps.resolveSessionLinkedSkills
      ? { resolveLinkedSkills: deps.resolveSessionLinkedSkills }
      : {}),
    ...(deps.resolveSessionOwnSkills ? { resolveOwnSkills: deps.resolveSessionOwnSkills } : {}),
    ...(deps.reportSessionLinkedSkills
      ? { reportLinkedSkills: deps.reportSessionLinkedSkills }
      : {}),
    // Wired by the real hosts only, so a test runtime never loads the bundled skill.
    ...(deps.nativeChatVisuals
      ? {
          prepareVisuals: visuals.createNativeChatVisualsDelivery({
            stateDirectory: deps.stateDirectory,
            logger: deps.logger,
            isEnabled: deps.nativeChatVisuals.isEnabled
          })
        }
      : {})
  }
}
