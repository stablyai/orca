import { isCustomAcpAgentId } from '../../../shared/agent-launch/custom-acp/custom-acp-agent'
import {
  expandHomeArgs,
  type resolveCliCommand
} from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { resolveExecutableCommandAsync } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import {
  resolveGuestNativeProgram,
  resolveGuestNativeProgramAsync
} from '../../wsl/filesystem/wsl-guest-windows-drive-path'

type ProgramOptions = NonNullable<Parameters<typeof resolveCliCommand>[1]>

// A custom agent's path names one file; PATH lookup would try it under each PATH entry first.
const namesOneFile = (agent: string, command: string): boolean =>
  isCustomAcpAgentId(agent) && /[\\/]|^[A-Za-z]:/.test(command)

export function resolveStockProgram(
  agent: string,
  command: string,
  options: ProgramOptions,
  resolve?: typeof resolveCliCommand
): string | null {
  // WSL PATH may contain drive-mounted Windows shims after native entries.
  return !resolve && namesOneFile(agent, command)
    ? (expandHomeArgs([command], options.homePath)[0] ?? command)
    : resolveGuestNativeProgram(command, options, resolve)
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
