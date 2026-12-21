import { isCustomAcpAgentId } from '../../../shared/agent-launch/custom-acp/custom-acp-agent'
import {
  expandHomeArgs,
  type resolveCliCommand
} from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { resolveExecutableCommandAsync } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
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
  return !resolve && namesOneFile(agent, command)
    ? (expandHomeArgs([command], options.homePath)[0] ?? command)
    : lookUp(command, options, resolve)
}

export async function resolveStockProgramAsync(
  agent: string,
  command: string,
  options: Parameters<typeof resolveGuestNativeProgramAsync>[1]
): Promise<string | null> {
  return namesOneFile(agent, command)
    ? ((await resolveExecutableCommandAsync(command, options)) ?? command)
    : resolveGuestNativeProgramAsync(command, options)
}
