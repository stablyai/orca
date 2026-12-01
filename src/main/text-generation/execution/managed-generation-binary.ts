import { isAbsolute } from 'node:path'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import { pathEnvRelativeTo } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { mergeCommandEnvironment } from '../../../shared/shell/launch/command-environment'
import {
  installedManagedAgentCommand,
  isManagedAgentCli,
  managedAgentCommand
} from '../../managed-agent-cli/managed-agent-cli-registry'
import { resolveGuestNativeProgramAsync } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import type { LocalGenerationTarget } from '../source-control-text-generation-types'

/** Orca's copy of the agent when the user has no `binary` of their own; null keeps the planned command. */
export async function managedGenerationBinary(
  agentId: string,
  plan: { binary: string; env?: Record<string, string> },
  target: LocalGenerationTarget
): Promise<string | null> {
  if (
    !isManagedAgentCli(agentId) ||
    !installedManagedAgentCommand(agentId) ||
    wslDistroForCommand(target.cwd, target.wslDistro)
  ) {
    return null
  }
  const env = mergeCommandEnvironment(target.env, plan.env, process.platform) ?? process.env
  const own = await resolveGuestNativeProgramAsync(plan.binary, {
    pathEnv: pathEnvRelativeTo(env.PATH ?? env.Path, target.cwd),
    homePath: process.platform === 'win32' ? (env.USERPROFILE ?? env.HOME) : env.HOME
  })
  // The user's own install keeps its bare name, so the spawn resolves it as before.
  return own !== null && isAbsolute(own) ? null : managedAgentCommand(agentId)
}
