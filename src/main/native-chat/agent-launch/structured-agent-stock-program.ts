import { isCustomAcpAgentId } from '../../../shared/agent-launch/custom-acp/custom-acp-agent'
import { stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import {
  expandLeadingHome,
  resolveExecutableCommand,
  type resolveCliCommand
} from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { resolveExecutableCommandAsync } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { AgentSessionPreSpawnError } from '../agent-session-wire/providers/structured-agent-session-adapter-errors'
import { resolveGuestNativeProgramAsync } from '../../wsl/filesystem/wsl-guest-windows-drive-path'

// A custom agent's path names one file; PATH lookup would try it under each PATH entry first.
const namesOneFile = (agent: string, command: string): boolean =>
  isCustomAcpAgentId(agent) && /[\\/]|^[A-Za-z]:/.test(command)

type ProgramOptions = NonNullable<Parameters<typeof resolveCliCommand>[1]>

/** A custom agent's own file path skips `lookUp`, the PATH search every other command gets. */
export function resolveStockProgram(
  agent: string,
  command: string,
  options: ProgramOptions,
  { resolve }: { resolve?: typeof resolveCliCommand },
  lookUp: (
    command: string,
    options: ProgramOptions,
    resolve?: typeof resolveCliCommand
  ) => string | null
): string | null {
  if (resolve || !namesOneFile(agent, command)) {
    return lookUp(command, options, resolve)
  }
  // The same Windows extensions the async path tries; a missing file stays the literal path.
  return (
    resolveExecutableCommand(command, options) ??
    expandLeadingHome(command, options.platform ?? process.platform, options.homePath)
  )
}

export async function resolveStockProgramAsync(
  agent: string,
  command: string,
  options: Parameters<typeof resolveGuestNativeProgramAsync>[1]
): Promise<string | null> {
  if (!namesOneFile(agent, command)) {
    return resolveGuestNativeProgramAsync(command, options)
  }
  const found = await resolveExecutableCommandAsync(command, options)
  if (found) {
    return found
  }
  const platform = options.platform ?? process.platform
  const path = expandLeadingHome(command, platform, options.homePath)
  // A workspace-relative path resolves at spawn; a missing absolute file stays missing.
  if (!(platform === 'win32' ? win32 : posix).isAbsolute(path)) {
    return command
  }
  // Only these establish the file is absent; a refused read (EACCES) is not a missing file.
  const present = await stat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== 'ENOENT' && error.code !== 'ENOTDIR'
  )
  throw new AgentSessionPreSpawnError(`${command} isn't a file Orca can run`, {
    reason: present ? 'agentCommandNotRunnable' : 'cliMissing'
  })
}
