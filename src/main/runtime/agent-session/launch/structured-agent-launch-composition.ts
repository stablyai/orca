// Compose shared admission, cwd, environment, visuals and child sealing; agent parts add only agent-specific inputs and never set cwd/sealed env.

import { toolFreeSession } from '../../../bots/bot-look-around-policy'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import * as providerRelayFrontPins from '../../../provider-relay/provider-relay-front-pins'
import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { StructuredAgentDefinition } from '../../../native-chat/agent-session-wire/providers/structured-agent-definition'
import * as nativeChatVisualsDelivery from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import { resolveAgentSessionLaunchDirectory } from './agent-session-launch-directory'
import { admittedRecord } from './structured-agent-launch-record-admission'
import type { StructuredAgentAdapterContext } from '../installation/structured-agent-runtime-registration-types'
import * as structuredSessionChildEnv from '../environment/structured-session-child-env'
import { NO_LINKED_SKILLS } from '../../../native-chat/native-chat-skill-roots'
import type {
  StructuredAgentLaunchBasis,
  StructuredAgentLaunchPart,
  StructuredAgentLaunchPartResolver,
  StructuredAgentLaunchReader,
  StructuredAgentLaunchResolver,
  StructuredAgentLaunchSources
} from './structured-agent-launch-composition-types'

export type {
  BotActionRulesOf,
  ComposedStructuredLaunch,
  StructuredAgentLaunchBasis,
  StructuredAgentLaunchPart,
  StructuredAgentLaunchPartResolver,
  StructuredAgentLaunchReader,
  StructuredAgentLaunchResolver,
  StructuredAgentLaunchSources,
  StructuredLaunchRequest
} from './structured-agent-launch-composition-types'

/** The first call's arguments decide. */
function once<A extends unknown[], T>(read: (...args: A) => T): (...args: A) => T {
  let result: { value: T } | null = null
  return (...args) => (result ??= { value: read(...args) }).value
}

async function composedPart<L>(
  definition: StructuredAgentDefinition,
  sources: StructuredAgentLaunchSources,
  part: StructuredAgentLaunchPartResolver<L>,
  identity: AgentSessionJournalIdentity,
  permissionMode: AgentChatPermissionChoice | undefined,
  /** The launch attempt, whose front pin is its own; absent for a read of the launch (a
   *  conversation copy): no front, and the chat's own launch's pin stays. */
  spawnToken: string | undefined
): Promise<
  StructuredAgentLaunchPart<L> & { cwd: string; explicitLaunchEnv: Record<string, string> }
> {
  const read = spawnToken === undefined
  const record = admittedRecord(definition, sources.store, identity.sessionId)
  const launchEnv = once(() => sources.resolveAgentLaunchEnv?.(definition.agent) ?? {})
  const launchDirectory = once(() => resolveAgentSessionLaunchDirectory(sources, record))
  // The launch after one refused its daemon front gets its tools at the app's own address.
  const mayFront = !read && !providerRelayFrontPins.takeProviderRelayFrontRefused(record.sessionId)
  const pin = (front: string | null) =>
    !read &&
    providerRelayFrontPins.pinProviderRelayFront({ chatKey: record.sessionId, spawnToken }, front)
  const readEnvironments = () => ({
    base: once(sources.resolveBaseEnvironment),
    agent: once(() => sources.resolveAgentEnvironment(definition.agent))
  })
  let environments = readEnvironments()
  const refresh = sources.refreshAfterMissingProgram
  const readOnly = sources.readOnlySession?.(record.sessionId) ?? null
  const toolFree = toolFreeSession(readOnly)
  const basis: StructuredAgentLaunchBasis = {
    record,
    launchDirectory,
    baseEnvironment: () => environments.base(),
    launchEnv,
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
    actionRules: readOnly ? null : (sources.botActionRules?.(record) ?? null),
    toolFree
  }
  // A launch that resolves no tools leaves no earlier launch's pin behind.
  pin(null)
  await sources.prepareLaunch?.(record, await launchDirectory())
  const composed = await part(basis, identity)
  return {
    ...composed,
    // Why: applied once here so no agent can opt out of stripping the launching pane's identity.
    inheritedEnvToDelete: [
      ...structuredSessionChildEnv.STRUCTURED_CHILD_ENV_TO_DELETE,
      ...composed.inheritedEnvToDelete
    ],
    cwd: await basis.launchDirectory(),
    explicitLaunchEnv: launchEnv()
  }
}

export function composeStructuredLaunch<L>(
  definition: StructuredAgentDefinition,
  sources: StructuredAgentLaunchSources,
  part: StructuredAgentLaunchPartResolver<L>
): StructuredAgentLaunchResolver<L> {
  return async ({ identity, spawnToken, permissionMode }) => {
    const resolved = await composedPart(
      definition,
      sources,
      part,
      identity,
      permissionMode,
      spawnToken
    )
    const record = admittedRecord(definition, sources.store, identity.sessionId)
    const sessionEnv = sources.resolveSessionEnv ? await sources.resolveSessionEnv(record) : null
    const child = await structuredSessionChildEnv.sealStructuredLaunchChildAsync({
      agent: definition.agent,
      sessionId: identity.sessionId,
      spawnToken,
      env: resolved.env,
      inheritedEnvToDelete: resolved.inheritedEnvToDelete,
      explicitLaunchEnv: resolved.explicitLaunchEnv,
      sessionEnv,
      cliRuntimeCommand: resolved.cliRuntimeCommand,
      prepareSelectedCodexHomeForChat: sources.prepareSelectedCodexHomeForChat,
      logger: sources.logger
    })
    admittedRecord(definition, sources.store, identity.sessionId)
    return {
      ...resolved.launch,
      cwd: resolved.cwd,
      env: child.env,
      envToDelete: child.envToDelete,
      commandEnv: { ...resolved.commandEnv, ...child.commandEnv }
    }
  }
}

export function composeStructuredLaunchRead<L>(
  definition: StructuredAgentDefinition,
  sources: StructuredAgentLaunchSources,
  part: StructuredAgentLaunchPartResolver<L>
): StructuredAgentLaunchReader<L> {
  return async (identity) => {
    const { launch, cwd, env, inheritedEnvToDelete } = await composedPart(
      definition,
      sources,
      part,
      identity,
      undefined,
      undefined
    )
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
    resolveBaseEnvironment: context.environment.resolveBaseEnvironment,
    resolveAgentEnvironment: context.environment.resolveAgentEnvironment,
    refreshAfterMissingProgram: context.environment.refreshAfterMissingProgram,
    ...(deps.resolveAgentLaunchEnv ? { resolveAgentLaunchEnv: deps.resolveAgentLaunchEnv } : {}),
    ...(deps.resolveSessionEnv ? { resolveSessionEnv: deps.resolveSessionEnv } : {}),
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
    ...(deps.botActionRules ? { botActionRules: deps.botActionRules } : {}),
    ...(deps.resolveSessionToolServers
      ? { resolveToolServers: deps.resolveSessionToolServers }
      : {}),
    ...(deps.prepareSessionLaunch ? { prepareLaunch: deps.prepareSessionLaunch } : {}),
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
          prepareVisuals: nativeChatVisualsDelivery.createNativeChatVisualsDelivery({
            stateDirectory: deps.stateDirectory,
            logger: deps.logger,
            isEnabled: deps.nativeChatVisuals.isEnabled
          })
        }
      : {})
  }
}
