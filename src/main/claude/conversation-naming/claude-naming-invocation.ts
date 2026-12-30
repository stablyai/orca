import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { requireLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { applyClaudeLaunchPreparation } from '../../claude-accounts/runtime-auth/environment'
import { agentSessionPinnedLaunchDirectory } from '../../runtime/agent-session/records/agent-session-record-launch-directory'
import type { StructuredAgentLaunchSources } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { resolveStructuredAgentCommand } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  claudeChildEnv,
  claudeChildHomePath,
  resolveClaudeChildEnvSources,
  type ClaudeEnvDeps
} from '../structured/launch/claude-structured-child-env'
import { applyPinnedClaudeAccountEnv } from '../structured/launch/claude-launch-account'
import { claudeStructuredLaunchArgs } from '../structured/launch/claude-structured-launch-args'
import {
  claudeConfigDirEnvPatch,
  withoutInheritedClaudeConfigDir
} from '../structured/launch/claude-config-dir-pin'
import { buildClaudeChildProcessEnv } from '../child-process/claude-child-process-environment'
import type {
  ClaudeStructuredLaunch,
  ClaudeStructuredLaunchPartDeps
} from '../structured/launch/claude-structured-launch-resolution'
import { inheritWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'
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
  resolvePinnedAccountId?: ClaudeStructuredLaunchPartDeps['resolvePinnedAccountId']
): (record: AgentSessionRecord) => Promise<ClaudeNamingInputs> {
  return (record) => {
    const configured = sources.resolveCommandSettings?.()
    const settings = configured ? structuredClone(configured) : undefined
    const overlay = { ...sources.resolveAgentLaunchEnv?.('claude') }
    const args = Promise.resolve(resolveArgs())
    const inherited = sources.resolveBaseEnvironment().then((value) => {
      const copy = { ...value }
      inheritWindowsDiscoveryPath(value, copy)
      return copy
    })
    const pinned = agentSessionPinnedLaunchDirectory(record)
    const directory = pinned
      ? Promise.resolve(pinned)
      : sources.resolveWorkspacePath(record.location.workspaceId)
    const router = getClaudeProfileRouter()
    const policy = router?.preparation()
    const systemHome = router?.systemDefaultHome()
    const savedHome = requireLegacyAgentSessionAccountHome(record.accountHome).path
    const pinnedAccountId = resolvePinnedAccountId?.(record)
    const pinnedHome = pinnedAccountId && (router?.accountHome(pinnedAccountId) ?? savedHome)
    return (async () => {
      const [cwd, baseEnv, launchArgs] = await Promise.all([directory, inherited, args])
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
      const { extraArgs } = claudeStructuredLaunchArgs(launchArgs, claudeChildHomePath(resolved))
      const env = claudeChildEnv(resolved, undefined, { runtimeOnPath: false })
      const selectedHome = policy
        ? policy.provenance === 'system'
          ? env.CLAUDE_CONFIG_DIR?.trim() || systemHome || policy.configDir
          : policy.configDir
        : savedHome
      const home = pinnedHome || selectedHome
      if (pinnedHome) {
        applyPinnedClaudeAccountEnv(env, pinnedHome)
      } else if (policy) {
        applyClaudeLaunchPreparation(env, policy)
      }
      Object.assign(env, claudeConfigDirEnvPatch(home, { env }))
      return {
        command: resolved.command,
        cwd,
        home: resolve(cwd, home),
        env,
        extraArgs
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
