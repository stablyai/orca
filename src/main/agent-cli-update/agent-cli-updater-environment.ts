import { basename, delimiter, dirname } from 'node:path'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { normalizePathEntry } from '../../shared/shell/command-resolution/node-cli-command-resolution'
import { quotePosixShellUnlessPlain } from '../../shared/shell/launch/shell-argument-quoting'
import { resolvePathEnvKey } from '../pty/environment/windows-path-segment-merge'
import { windowsPathSegmentKey } from '../startup/shell-environment/windows-shell-path-ownership'
import { getSystem32Dir } from '../windows/windows-command-paths'
import type { OwnAgentCli } from './agent-cli-own-install'
import type { AgentCliUpdatePlan } from './agent-cli-update-agents'

/**
 * On Windows, puts System32 first on Codex's updater PATH. Its install.ps1 calls `tar` with drive
 * paths; Git for Windows' GNU tar, often earlier on PATH, reads `C:\...` as a remote host and the
 * update fails. Other updaters keep their PATH: System32's bash.exe would shadow Git's bash.
 */
export function agentCliUpdaterEnvironment(
  agent: AgentCliUpdateAgent,
  env: Record<string, string>,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  if (platform !== 'win32' || agent !== 'codex') {
    return env
  }
  const key = resolvePathEnvKey(env, platform)
  const system32 = getSystem32Dir(env)
  const system32Key = windowsPathSegmentKey(system32)
  const rest = (env[key] ?? '').split(';').filter((dir) => {
    const entry = normalizePathEntry('win32', dir)
    return entry !== '' && windowsPathSegmentKey(entry) !== system32Key
  })
  return { ...env, [key]: [system32, ...rest].join(';') }
}

/**
 * A CLI's updater picks the install to update, and the npm that owns it, from where PATH finds them.
 * Behind the user's own link it refuses, waits on a prompt or installs a second copy elsewhere.
 */
export function agentCliUpdaterLaunch(
  agent: AgentCliUpdateAgent,
  cli: Pick<OwnAgentCli, 'program' | 'env' | 'packageManagerLink'>
): { program: string; env: Record<string, string> } {
  const env = agentCliUpdaterEnvironment(agent, cli.env)
  const link = cli.packageManagerLink
  if (!link) {
    return { program: cli.program, env }
  }
  const key = resolvePathEnvKey(env, process.platform)
  const path = [dirname(link), env[key]].filter(Boolean).join(delimiter)
  return { program: link, env: { ...env, [key]: path } }
}

/** The update as typed in the user's terminal, where their link and another Node's npm can come first. */
export function agentCliUpdateCommand(
  cli: Pick<OwnAgentCli, 'command' | 'packageManagerLink'>,
  plan: AgentCliUpdatePlan
): string {
  const link = cli.packageManagerLink
  const command = plan.runnable
    ? [link ? quotePosixShellUnlessPlain(basename(link)) : cli.command, ...plan.args].join(' ')
    : plan.command
  if (!link || !(plan.runnable || command.startsWith('npm '))) {
    return command
  }
  return `PATH="${dirname(link).replace(/["$`\\]/g, '\\$&')}:$PATH" ${command}`
}
