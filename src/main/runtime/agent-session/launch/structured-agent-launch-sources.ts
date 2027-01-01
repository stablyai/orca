import type { SessionEnvResolver } from './structured-session-env-resolver'
import type { StructuredAgentCopyLaunch } from '../installation/structured-agent-session-runtime-contract'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import type { SuggestInput, SuggestOutcome } from '../../../bots/look-around/bot-look-around-state'
import type { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  createNativeChatVisualsDelivery,
  type PrepareNativeChatVisuals
} from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import type { StructuredAgentAdapterContext } from '../installation/structured-agent-runtime-registration-types'
import type { LinkedSkills } from '../../../native-chat/native-chat-skill-roots'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'

/** Where a launch's shared inputs come from. */
export type StructuredAgentLaunchSources = {
  store: Pick<
    AgentSessionRecordStore,
    'selectWritableRecord' | 'requireWritableRecord' | 'pinLaunchDirectory'
  >
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  awaitHostAccount?: () => Promise<void>
  resolveBaseEnvironment: () => Promise<Record<string, string>>
  /** The base environment with the user's overlay for `agent` laid over it. */
  resolveAgentEnvironment: (agent: string) => Promise<Record<string, string>>
  resolveAgentLaunchEnv?: (agent: string) => Record<string, string>
  resolveSessionEnv?: SessionEnvResolver
  /** Selected managed Codex account home for non-Codex chat spawns; null leaves CODEX_HOME untouched. */
  prepareSelectedCodexHomeForChat?: () => Promise<string | null>
  logger?: Pick<StructuredAgentSessionLogger, 'warn'>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  /** See `StructuredAgentSessionRuntimeDeps.resolveAgentCopyLaunch`. */
  resolveAgentCopyLaunch?: (agent: string, copyId: string) => StructuredAgentCopyLaunch | null
  prepareVisuals?: PrepareNativeChatVisuals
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
  suggestFromLook?: (sessionId: string, input: SuggestInput) => SuggestOutcome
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
    ...(deps.prepareSelectedCodexHomeForChat
      ? { prepareSelectedCodexHomeForChat: deps.prepareSelectedCodexHomeForChat }
      : {}),
    logger: deps.logger,
    ...(deps.resolveAgentCommandSettings
      ? { resolveCommandSettings: deps.resolveAgentCommandSettings }
      : {}),
    ...(deps.resolveAgentCopyLaunch ? { resolveAgentCopyLaunch: deps.resolveAgentCopyLaunch } : {}),
    ...(deps.resolveSessionInstructions
      ? { resolveInstructions: deps.resolveSessionInstructions }
      : {}),
    ...(deps.readOnlySession ? { readOnlySession: deps.readOnlySession } : {}),
    ...(deps.suggestFromLook ? { suggestFromLook: deps.suggestFromLook } : {}),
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
          prepareVisuals: createNativeChatVisualsDelivery({
            stateDirectory: deps.stateDirectory,
            logger: deps.logger,
            isEnabled: deps.nativeChatVisuals.isEnabled
          })
        }
      : {})
  }
}
