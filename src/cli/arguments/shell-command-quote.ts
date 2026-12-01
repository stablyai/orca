import { quoteWindowsCmdArgument } from '@orca/process-host/windows-command-line'
import type { AgentStartupShell } from '../../shared/agent-launch/startup/tui-agent-startup-shell'
import { quotePowerShellLiteral } from '../../shared/shell/launch/powershell-native-argument'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import { resolveWindowsShellStartupFamily } from '../../shared/shell/launch/windows-terminal-shell'

function resolveWindowsCliShell(env: NodeJS.ProcessEnv): AgentStartupShell {
  const configured = env.ORCA_TERMINAL_WINDOWS_SHELL ?? env.ORCA_WINDOWS_SHELL
  if (configured?.trim()) {
    return resolveWindowsShellStartupFamily(configured)
  }
  if (env.MSYSTEM) {
    return 'posix'
  }
  // cmd.exe sets PROMPT without a POSIX SHELL; PowerShell launched directly leaves PROMPT unset.
  if (env.PROMPT && !env.SHELL) {
    return 'cmd'
  }
  return 'powershell'
}

// What PowerShell expands or ends a quote at, and what cmd.exe runs outside quotes.
const POWERSHELL_QUOTED_SPECIALS = /[$`"\u201C-\u201E]/
const CMD_OPERATORS = /[&|<>^\r\n]/

export function quoteCliCommandArgument(value: string): string {
  if (/^[a-zA-Z0-9._:/@-]+$/.test(value)) {
    return value
  }
  if (process.platform === 'win32') {
    const shell = resolveWindowsCliShell(process.env)
    if (shell === 'cmd') {
      return quoteWindowsCmdArgument(value)
    }
    if (shell === 'posix') {
      return quotePosixShell(value)
    }
    // Why: single quotes keep `$`, backticks and `"` literal in PowerShell,
    // while values with cmd operators keep double quotes.
    return POWERSHELL_QUOTED_SPECIALS.test(value) && !CMD_OPERATORS.test(value)
      ? quotePowerShellLiteral(value)
      : `"${value.replace(/"/g, '\\"')}"`
  }
  return quotePosixShell(value)
}

/** The argument quoted safely for every shell the CLI's printed commands target, or null when no
 *  quoting is: on Windows, characters PowerShell expands next to a cmd.exe operator. */
export function quoteCliCommandArgumentForEveryShell(value: string): string | null {
  return process.platform === 'win32' &&
    POWERSHELL_QUOTED_SPECIALS.test(value) &&
    CMD_OPERATORS.test(value)
    ? null
    : quoteCliCommandArgument(value)
}
