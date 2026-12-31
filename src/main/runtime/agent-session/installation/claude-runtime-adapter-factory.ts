import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { ClaudeCliLaunch } from '../../../claude/cli-capabilities/claude-cli-flag-support'
import {
  claudeDiscoveryArgs,
  claudeDiscoveryOptions
} from '../../../claude/structured/launch/claude-discovery-options'
import { claudeChildHomePath } from '../../../claude/structured/launch/claude-structured-child-env'
import { claudeTakesPluginDirs } from '../../../claude/structured/launch/claude-structured-launch-flags'
import { claudeStructuredLaunchPart } from '../../../claude/structured/launch/claude-structured-launch-resolution'
import { withClaudeWorkspaceTrust } from '../../../claude/structured/launch/claude-structured-workspace-trust'
import { claudeNamingInvocation } from '../../../claude/conversation-naming/claude-naming-invocation'
import { createClaudeCommandCatalogProbe } from '../../../claude/command-catalog/claude-command-catalog-probe'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { createStructuredClaudeRuntimeAdapter } from './structured-claude-runtime-adapter'
import { nameChatFromClaudeRename } from '../naming/claude-user-rename'
import {
  claudeLaunchEnvOverlay,
  claudeListingDeps
} from '../model-catalog/structured-agent-model-catalog-discovery'
import {
  composeStructuredLaunch,
  structuredAgentLaunchSources
} from '../launch/structured-agent-launch-composition'
import {
  linkedSkills,
  optionalBackgroundCompaction,
  visualsSkill,
  type AtRestDiscoveryDeps
} from './structured-agent-at-rest-discovery'
import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter
} from './structured-agent-runtime-registration-types'

/** Claude's discovery flags for a resting chat, minus its own scratch folder (output, not skills). */
function claudeAtRestDiscovery(deps: AtRestDiscoveryDeps) {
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
        homePath: claudeChildHomePath({ inheritedEnv: launch.env, overlay: undefined }),
        visuals: visuals && { pluginDir: plugins ? visuals.pluginDir : null },
        linkedRoot: linked.root
      })
    )
  }
}

export function createClaudeAdapter(
  context: StructuredAgentAdapterContext
): StructuredAgentRuntimeAdapter {
  const { deps, store, followUps, host } = context
  const overlay = claudeLaunchEnvOverlay(deps).resolveEnv
  const resolveAccountHome = deps.resolveAgentAccountHome
  return createStructuredClaudeRuntimeAdapter({
    store,
    ...(deps.bindClaudeRateLimits ? { bindAccountRateLimits: deps.bindClaudeRateLimits } : {}),
    namingInputs: claudeNamingInvocation(
      structuredAgentLaunchSources(context),
      () => deps.resolveLaunchArgs('claude'),
      deps.resolveClaudeCommand
    ),
    resolveWorkspacePath: deps.resolveWorkspacePath,
    ...(resolveAccountHome ? { resolveAccountHome: () => resolveAccountHome('claude') } : {}),
    resolveLaunch: composeStructuredLaunch(
      CLAUDE_STRUCTURED_AGENT,
      structuredAgentLaunchSources(context),
      withClaudeWorkspaceTrust(
        claudeStructuredLaunchPart({
          resolveLaunchArgs: () => deps.resolveLaunchArgs('claude'),
          ...(deps.resolveClaudeCommand ? { resolveCommand: deps.resolveClaudeCommand } : {}),
          resolveAuthPolicy: deps.resolveClaudeAuthPolicy,
          ...(deps.nativeChatClaudeArtifactTool
            ? { artifactTool: deps.nativeChatClaudeArtifactTool }
            : {}),
          ...(deps.claudeCliFlags ? { cliFlags: deps.claudeCliFlags } : {}),
          ...(deps.nativeChatPromptSuggestions
            ? { promptSuggestions: deps.nativeChatPromptSuggestions }
            : {}),
          ...optionalBackgroundCompaction(deps.nativeChatBackgroundCompaction)
        }),
        deps.workspaceTrust
      )
    ),
    ...optionalBackgroundCompaction(deps.nativeChatBackgroundCompaction),
    ...(deps.resolveClaudeCommand ? { resolveClaudeCommand: deps.resolveClaudeCommand } : {}),
    ...(deps.claudeCliFlags ? { claudeCliFlags: deps.claudeCliFlags } : {}),
    ...(overlay ? { resolveClaudeLaunchEnv: overlay } : {}),
    resolveClaudeInheritedEnv: context.environment.resolveBaseEnvironment,
    atRestCommandProbe: createClaudeCommandCatalogProbe(claudeListingDeps(context)),
    atRestDiscovery: claudeAtRestDiscovery(deps),
    onLifecycleEvent: context.deliverLifecycle,
    logger: deps.logger,
    onChildWorkEvidence: (...args) => host()?.publishChildWorkEvidence(...args),
    onDispatchSettledLate: followUps.onDispatchSettledLate,
    onHeldSendsChanged: ({ sessionId }) => host()?.publishWorkChanged(sessionId),
    onUserRenamed: nameChatFromClaudeRename({
      naming: deps.conversationNaming,
      logger: deps.logger
    }),
    ...(deps.openClaudeConnection ? { openClaudeConnection: deps.openClaudeConnection } : {}),
    ...(deps.readProcessStartTime ? { readProcessStartTime: deps.readProcessStartTime } : {})
  })
}
