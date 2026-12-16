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
 * When that is the user's own link or another Node, it refuses, waits on a prompt or installs a second copy.
 */
export function agentCliUpdaterLaunch(
  agent: AgentCliUpdateAgent,
  cli: Pick<OwnAgentCli, 'program' | 'env' | 'packageManager'>
): { program: string; env: Record<string, string> } {
  const env = agentCliUpdaterEnvironment(agent, cli.env)
  const manager = cli.packageManager
  const program = manager?.link ?? cli.program
  if (!manager || (manager.commandOnPath && manager.managerOnPath)) {
    return { program, env }
  }
  const key = resolvePathEnvKey(env, process.platform)
  return {
    program,
    env: { ...env, [key]: [dirname(program), env[key]].filter(Boolean).join(delimiter) }
  }
}

/** The update as the user types it, led by the owning folder only where their PATH leads elsewhere. */
export function agentCliUpdateCommand(
  cli: Pick<OwnAgentCli, 'command' | 'packageManager'>,
  plan: AgentCliUpdatePlan
): string {
  const manager = cli.packageManager
  if (!manager) {
    return plan.runnable ? [cli.command, ...plan.args].join(' ') : plan.command
  }
  const command = plan.runnable
    ? [quotePosixShellUnlessPlain(basename(manager.link)), ...plan.args].join(' ')
    : manager.kind === 'bun'
      ? plan.command.replace(/^npm install -g /, 'bun add -g ')
      : plan.command
  const found = plan.runnable
    ? manager.commandOnPath && manager.managerOnPath
    : manager.managerOnPath || !command.startsWith(`${manager.kind} `)
  return found
    ? command
    : `PATH=${quotePosixShellUnlessPlain(dirname(manager.link))}:"$PATH" ${command}`
}
