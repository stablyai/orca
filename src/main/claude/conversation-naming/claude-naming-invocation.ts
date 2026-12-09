import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { requireLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { applyClaudeEnvPatch } from '../../claude-accounts/runtime-auth/environment'
import { agentSessionPinnedLaunchDirectory } from '../../runtime/agent-session/records/agent-session-record-launch-directory'
import type { StructuredAgentLaunchSources } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { resolveStructuredAgentCommand } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  claudeChildEnv,
  resolveClaudeChildEnvSources,
  type ClaudeEnvDeps
} from '../structured/launch/claude-structured-child-env'
import { claudeStructuredLaunchArgs } from '../structured/launch/claude-structured-launch-args'
import {
  claudeConfigDirEnvPatch,
  withoutInheritedClaudeConfigDir
} from '../structured/launch/claude-config-dir-pin'
import {
  buildClaudeChildProcessEnv,
  stripEnvKeys
} from '../child-process/claude-child-process-environment'
import { withoutClaudeChatEntrypoint } from '../../../shared/agent-launch/startup/claude-chat-entrypoint'
import {
  CLAUDE_PROVIDER_CONFLICTING_ENV_PREFIXES,
  applyBotProviderLaunchEnv
} from '../../bots/bot-provider-launch-env'
import {
  CLAUDE_PROVIDER_ISOLATED_BLOCKED_FLAGS,
  CLAUDE_PROVIDER_ISOLATED_SETTING_SOURCES
} from '../structured/launch/claude-discovery-options'
import type { ClaudeStructuredLaunch } from '../structured/launch/claude-structured-launch-resolution'
import { resolve } from 'node:path'

export type ClaudeNamingInputs = {
  command: string
  cwd: string
  home: string
  env: Readonly<Record<string, string>>
  extraArgs: Readonly<Record<string, string | null>>
}

/** Capture the selected policy now; only its independent I/O remains on the naming task. */
export function claudeNamingInvocation(
  sources: StructuredAgentLaunchSources,
  resolveArgs: () => Promise<string[]> | string[],
  resolveCommand?: ClaudeEnvDeps['resolveCommand']
): (record: AgentSessionRecord) => Promise<ClaudeNamingInputs> {
  return (record) => {
    const configured = sources.resolveCommandSettings?.()
    const settings = configured ? structuredClone(configured) : undefined
    const overlay = { ...sources.resolveAgentLaunchEnv?.('claude') }
    const args = Promise.resolve(resolveArgs()).then((value) => claudeStructuredLaunchArgs(value))
    const inherited = sources.resolveBaseEnvironment().then((value) => ({ ...value }))
    const pinned = agentSessionPinnedLaunchDirectory(record)
    const directory = pinned
      ? Promise.resolve(pinned)
      : sources.resolveWorkspacePath(record.location.workspaceId)
    const router = getClaudeProfileRouter()
    const policy = router?.preparation()
    const systemHome = router?.systemDefaultHome()
    const savedHome = requireLegacyAgentSessionAccountHome(record.accountHome).path
    return (async () => {
      const [cwd, baseEnv, configuredArgs, providerPlan] = await Promise.all([
        directory,
        inherited,
        args,
        sources.resolveBotProviderLaunch?.(record) ?? Promise.resolve(null)
      ])
      const resolved = await resolveClaudeChildEnvSources({
        resolveEnv: () => overlay,
        resolveInheritedEnv: () => Promise.resolve(baseEnv),
        resolveWorkingDirectory: () => cwd,
        ...(settings
          ? {
              resolveCommand: (options) =>
                resolveStructuredAgentCommand('claude', settings, options)
            }
          : resolveCommand
            ? { resolveCommand }
            : {})
      })
      const baseChildEnv = claudeChildEnv(resolved, undefined, { runtimeOnPath: false })
      if (providerPlan) {
        const providerEnv = applyBotProviderLaunchEnv(baseChildEnv, providerPlan)
        const home = providerPlan.isolatedConfigDir
        Object.assign(providerEnv, claudeConfigDirEnvPatch(home, { env: providerEnv }))
        const extraArgs = Object.fromEntries(
          Object.entries(configuredArgs.extraArgs).filter(
            ([flag]) => !CLAUDE_PROVIDER_ISOLATED_BLOCKED_FLAGS.has(flag)
          )
        )
        extraArgs['setting-sources'] = CLAUDE_PROVIDER_ISOLATED_SETTING_SOURCES.join(',')
        extraArgs['strict-mcp-config'] = null
        return {
          command: resolved.command,
          cwd,
          home: resolve(cwd, home),
          env: providerEnv,
          extraArgs
        }
      }
      const env = baseChildEnv
      const home = policy
        ? policy.provenance === 'system'
          ? env.CLAUDE_CONFIG_DIR?.trim() || systemHome || policy.configDir
          : policy.configDir
        : savedHome
      if (policy) {
        applyClaudeEnvPatch(env, policy.envPatch)
      }
      Object.assign(env, claudeConfigDirEnvPatch(home, { env }))
      return {
        command: resolved.command,
        cwd,
        home: resolve(cwd, home),
        env,
        extraArgs: configuredArgs.extraArgs
      }
    })()
  }
}

/** Owned contexts always use their actual launch, including its account and configured args. */
export function claudeNamingLaunchInputs(
  launch: ClaudeStructuredLaunch,
  options: { inheritedEnv?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}
): ClaudeNamingInputs {
  const platform = options.platform ?? process.platform
  const isProviderMode = launch.botProviderBinding?.authMode === 'provider'
  const builtEnv = buildClaudeChildProcessEnv(
    {
      ...launch.env,
      ...claudeConfigDirEnvPatch(launch.claudeConfigDir, { env: launch.env })
    },
    {
      inheritedEnv: withoutInheritedClaudeConfigDir(options.inheritedEnv ?? process.env),
      ...(isProviderMode ? { envPrefixesToDelete: CLAUDE_PROVIDER_CONFLICTING_ENV_PREFIXES } : {}),
      platform
    }
  )
  if (launch.envToDelete && launch.envToDelete.length > 0) {
    stripEnvKeys(builtEnv, launch.envToDelete, platform)
  }
  const env = launch.omitClaudeEntrypoint
    ? withoutClaudeChatEntrypoint(builtEnv, platform)
    : builtEnv
  const extraArgs: Record<string, string | null> = { ...launch.options.extraArgs }
  if (isProviderMode) {
    for (const flag of CLAUDE_PROVIDER_ISOLATED_BLOCKED_FLAGS) {
      delete extraArgs[flag]
    }
    extraArgs['setting-sources'] = CLAUDE_PROVIDER_ISOLATED_SETTING_SOURCES.join(',')
    extraArgs['strict-mcp-config'] = null
  }
  return {
    command: launch.pathToClaudeCodeExecutable,
    cwd: launch.cwd,
    home: resolve(launch.cwd, launch.claudeConfigDir),
    env,
    extraArgs
  }
}
