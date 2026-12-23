import type { CommandHandler } from '../dispatch/dispatch'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  SHELL_COMPLETION_SHELLS,
  isCompletionCommandName,
  isCompletionShell,
  renderCompletionScript
} from './completion-shells'

export const COMPLETION_HANDLERS: Record<string, CommandHandler> = {
  // Runtime-free so it works before Orca starts and over SSH.
  completion: async ({ flags }) => {
    const shell = flags.get('shell')
    if (typeof shell !== 'string' || !isCompletionShell(shell)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Name a shell: ${SHELL_COMPLETION_SHELLS.join(', ')}.`
      )
    }
    // Linux and WSL install the CLI as orca-ide; a WSL shell runs this Windows CLI through a bridge.
    const commandName =
      flags.get('command-name') ??
      (process.platform === 'linux' || getWslCallerDistro() ? 'orca-ide' : 'orca')
    if (typeof commandName !== 'string' || !isCompletionCommandName(commandName)) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--command-name takes a command name such as orca or orca-ide, without a path.'
      )
    }
    process.stdout.write(renderCompletionScript(shell, commandName))
  }
}
