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
  resetClaudeConfigDirEnv,
  withoutInheritedClaudeConfigDir
} from '../structured/launch/claude-config-dir-pin'
import { buildClaudeChildProcessEnv } from '../child-process/claude-child-process-environment'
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
  resolveCommand?: ClaudeEnvDeps['resolveCommand'],
  /** The chat's own saved account (its bot's); absent or null follows the selection. */
  resolveAccountId?: (record: AgentSessionRecord) => string | null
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
    const accountId = resolveAccountId?.(record) ?? null
    const policy = router?.preparation(accountId)
    // An own account without its own login runs in the default folder, whatever the env names.
    const ownOnDefault = Boolean(accountId) && policy?.provenance === 'system'
    const userConfigDir = router?.userConfigDir(true)
    const systemHome = router?.systemDefaultHome()
    const savedHome = requireLegacyAgentSessionAccountHome(record.accountHome).path
    return (async () => {
      const [cwd, baseEnv, configuredArgs] = await Promise.all([directory, inherited, args])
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
      const env = claudeChildEnv(resolved, undefined, { runtimeOnPath: false })
      if (ownOnDefault) {
        resetClaudeConfigDirEnv(env, userConfigDir)
      }
      const home = policy
        ? policy.provenance === 'system' && !ownOnDefault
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
export function claudeNamingLaunchInputs(launch: ClaudeStructuredLaunch): ClaudeNamingInputs {
  const env = buildClaudeChildProcessEnv(
    {
      ...launch.env,
      ...claudeConfigDirEnvPatch(launch.claudeConfigDir, { env: launch.env })
    },
    {
      inheritedEnv: withoutInheritedClaudeConfigDir(process.env)
    }
  )
  for (const key of launch.envToDelete ?? []) {
    delete env[key]
  }
  return {
    command: launch.pathToClaudeCodeExecutable,
    cwd: launch.cwd,
    home: resolve(launch.cwd, launch.claudeConfigDir),
    env,
    extraArgs: { ...launch.options.extraArgs }
  }
}
