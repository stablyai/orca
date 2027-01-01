import { isAbsolute } from 'node:path'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import { pathEnvRelativeTo } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { isCodexAppFallback } from '#shared/shell/command-resolution/codex-app-launcher'
import { mergeCommandEnvironment } from '#shared/shell/launch/command-environment'
import { chooseAntigravityHostProgram } from '../../managed-agent-cli/managed-agent-cli-choice'
import {
  installedManagedAgentCommand,
  isManagedAgentCli,
  managedAgentCommand
} from '../../managed-agent-cli/managed-agent-cli-registry'
import { resolveGuestNativeProgramAsync } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import {
  inheritWindowsDiscoveryPath,
  readWindowsDiscoveryPath
} from '../../pty/environment/windows-app-path'
import { resolveSourceControlAgentProgram } from './source-control-agent-launch'
import type { LocalGenerationTarget } from '../source-control-text-generation-types'

/** The user's own resolved executable, else Orca's installed copy; null keeps the planned command.
 *  `useCwdForNative` must match the spawn's flag: a spawn that ignores the workspace cwd resolves
 *  relative PATH entries from Orca's cwd, never from checkout content. */
export async function managedGenerationBinary(
  agentId: string,
  plan: { binary: string; env?: Record<string, string> },
  target: LocalGenerationTarget,
  useCwdForNative = true,
  signal?: AbortSignal
): Promise<string | null> {
  if (
    !isManagedAgentCli(agentId) ||
    !installedManagedAgentCommand(agentId) ||
    wslDistroForCommand(target.cwd, target.wslDistro)
  ) {
    return null
  }
  const env = mergeCommandEnvironment(target.env, plan.env, process.platform) ?? process.env
  if (target.env) {
    inheritWindowsDiscoveryPath(target.env, env)
  }
  const pathEnv = pathEnvRelativeTo(
    readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path,
    useCwdForNative ? target.cwd : process.cwd()
  )
  const own = await resolveGuestNativeProgramAsync(plan.binary, {
    pathEnv,
    homePath: process.platform === 'win32' ? (env.USERPROFILE ?? env.HOME) : env.HOME,
    ...(signal ? { signal } : {})
  })
  if (agentId === 'antigravity') {
    return (
      await chooseAntigravityHostProgram({
        ownCommand: own !== null && isAbsolute(own) ? own : null,
        env,
        countUse: true,
        signal
      })
    ).command
  }
  // Keep the resolved executable so launch cannot look it up in a different home.
  if (own !== null && isAbsolute(own)) {
    return agentId === 'codex' && isCodexAppFallback(own, pathEnv)
      ? (managedAgentCommand(agentId) ?? own)
      : own
  }
  return managedAgentCommand(agentId)
}

/** What the generation spawn should run, found before it so the spawn never walks PATH on the main
 *  thread; null when the agent CLI is not installed. An override never runs Orca's copy. */
export async function resolveGenerationBinary(input: {
  agentId: string
  agentCommandOverride?: string
  plan: { binary: string; env?: Record<string, string> }
  target: LocalGenerationTarget
  useCwdForNative: boolean
  signal?: AbortSignal
}): Promise<string | null> {
  const { agentId, plan, target, useCwdForNative, signal } = input
  const managed = input.agentCommandOverride?.trim()
    ? null
    : await managedGenerationBinary(agentId, plan, target, useCwdForNative, signal)
  if (managed !== null) {
    return managed
  }
  if (/[\\/]/.test(plan.binary) || wslDistroForCommand(target.cwd, target.wslDistro)) {
    return plan.binary
  }
  return resolveSourceControlAgentProgram({
    binary: plan.binary,
    cwd: target.cwd,
    env: mergeCommandEnvironment(target.env, plan.env, process.platform),
    useCwdForNative,
    signal
  })
}
