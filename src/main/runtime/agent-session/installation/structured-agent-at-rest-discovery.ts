// What a resting chat's `/` probe loads: the same discovery inputs its launch would get, so the
// provider lists what the chat would load, without starting it.
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { mcpServerWorkspaceKeyOf } from '../../../../shared/mcp-servers/mcp-servers'
import { agentSessionAttachmentStoreRoot } from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { NO_LINKED_SKILLS } from '../../../native-chat/native-chat-skill-roots'
import { enabledNativeChatVisualsSkill } from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import { createClaudeCommandCatalogProbe } from '../../../claude/command-catalog/claude-command-catalog-probe'
import type { ClaudeModelCatalogProbeDeps } from '../../../claude/model-catalog/claude-model-catalog-probe'
import type { ClaudeCliLaunch } from '../../../claude/cli-capabilities/claude-cli-flag-support'
import {
  claudeDiscoveryArgs,
  claudeDiscoveryOptions
} from '../../../claude/structured/launch/claude-discovery-options'
import { claudeTakesPluginDirs } from '../../../claude/structured/launch/claude-structured-launch-flags'
import { codexSkillRoots } from '../../../codex/structured/launch/codex-structured-skill-roots'
import { AcpAtRestCommandCatalog } from '../../../acp/discovery/acp-at-rest-commands'
import { acpListsCommandsAtRest } from '../../../acp/discovery/acp-model-discovery-policy'
import type { AcpLaunchSpec } from '../../../acp/launch/acp-launch-contract'
import { resolveNativeChatVisualsSkillLocation } from '../../../native-chat/conversation-files/native-chat-visuals-skill-location'
import type { StructuredAgentAdapterContext } from './structured-agent-runtime-registration-types'
import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'

type AtRestDiscoveryDeps = Pick<
  StructuredAgentSessionRuntimeDeps,
  | 'prepareSessionLinkedSkills'
  | 'readOnlySession'
  | 'resolveSessionAtRestHostMcpAccess'
  | 'isBotHome'
  | 'nativeChatVisuals'
  | 'resolveLaunchArgs'
  | 'stateDirectory'
  | 'claudeCliFlags'
>

/** The bot folder a launch would load; rejects when it can't be brought up to date. */
async function linkedSkills(deps: AtRestDiscoveryDeps, record: AgentSessionRecord) {
  return (await deps.prepareSessionLinkedSkills?.(record)) ?? NO_LINKED_SKILLS
}

/** The visuals skill a launch would load: none for a read-only chat, or with visuals off. */
async function visualsSkill(deps: AtRestDiscoveryDeps, record: AgentSessionRecord) {
  return !deps.nativeChatVisuals || deps.readOnlySession?.(record.sessionId)
    ? null
    : enabledNativeChatVisualsSkill({ isEnabled: deps.nativeChatVisuals.isEnabled })
}

/** Claude's discovery flags for a resting chat, minus its own scratch folder (output, not skills). */
export function claudeAtRestDiscovery(deps: AtRestDiscoveryDeps) {
  return async (record: AgentSessionRecord, launch: ClaudeCliLaunch): Promise<string[]> => {
    const [linked, visuals, configuredArgs] = await Promise.all([
      linkedSkills(deps, record),
      visualsSkill(deps, record),
      deps.resolveLaunchArgs('claude')
    ])
    const plugins = visuals && (await claudeTakesPluginDirs(deps.claudeCliFlags, launch))
    return claudeDiscoveryArgs(
      claudeDiscoveryOptions({
        configuredArgs,
        attachmentDirectory: agentSessionAttachmentStoreRoot(deps.stateDirectory),
        visuals: visuals && { pluginDir: plugins ? visuals.pluginDir : null },
        linkedRoot: linked.root
      })
    )
  }
}

/** Claude's at-rest command probe, discovery flags, and read-only/bot host-MCP scope. */
export function claudeAtRestCommandsConfig(
  deps: AtRestDiscoveryDeps,
  listingDeps: ClaudeModelCatalogProbeDeps
) {
  const readOnly = deps.readOnlySession
  const hostMcpAccess =
    deps.resolveSessionAtRestHostMcpAccess ??
    (deps.isBotHome
      ? (record: AgentSessionRecord) =>
          deps.isBotHome!(record.location.workspaceId)
            ? { allowed: false, workspaceKey: null }
            : { allowed: true, workspaceKey: mcpServerWorkspaceKeyOf(record.location.workspaceId) }
      : undefined)
  return {
    atRestCommandProbe: createClaudeCommandCatalogProbe(listingDeps, deps.claudeCliFlags),
    atRestDiscovery: claudeAtRestDiscovery(deps),
    ...(readOnly || hostMcpAccess
      ? {
          atRestMcpSkills: {
            ...(readOnly
              ? { readOnlySession: (sessionId: string) => Boolean(readOnly(sessionId)) }
              : {}),
            ...(hostMcpAccess ? { hostMcpAccess } : {})
          }
        }
      : {})
  }
}

/** Codex's skill roots for a resting chat. A bot with no linked projects passes no linked root, so
 *  it shares the probe of chats without one; a link change retires its menu. */
export function codexAtRestSkillRoots(deps: AtRestDiscoveryDeps) {
  return async (record: AgentSessionRecord): Promise<string[]> => {
    const [linked, visuals] = await Promise.all([
      linkedSkills(deps, record),
      visualsSkill(deps, record)
    ])
    return codexSkillRoots({
      ...(visuals ? { visualsSkillsRoot: visuals.skillsRoot } : {}),
      ...(linked.root && linked.projects.length > 0
        ? { linkedSkillsRoot: linked.root.skillsRoot }
        : {})
    })
  }
}

/** A throwaway session in the chat's folder reports the commands that chat gets. */
export function acpAtRestCommandCatalog(
  spec: AcpLaunchSpec,
  context: StructuredAgentAdapterContext
): { atRestCommands: AcpAtRestCommandCatalog } | Record<never, never> {
  if (!acpListsCommandsAtRest(spec.modelDiscovery)) {
    return {}
  }
  const { deps } = context
  return {
    atRestCommands: new AcpAtRestCommandCatalog(spec, {
      ...deps.acpLaunchCommand,
      resolveWorkspacePath: deps.resolveWorkspacePath,
      resolveEnvironment: context.environment.resolveBaseEnvironment,
      refreshEnvironmentAfterMiss: context.environment.refreshAfterMissingProgram,
      resolveLaunchEnv: deps.resolveAgentLaunchEnv,
      resolveCommandSettings: deps.resolveAgentCommandSettings,
      dataDirectory: deps.stateDirectory,
      resolveVisualsSkill: () =>
        deps.nativeChatVisuals && deps.nativeChatVisuals.isEnabled?.() !== false
          ? resolveNativeChatVisualsSkillLocation()
          : Promise.resolve(null),
      logger: deps.logger
    })
  }
}
