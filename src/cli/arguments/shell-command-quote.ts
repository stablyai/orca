import { quoteWindowsCmdArgument } from '@orca/process-host/windows-command-line'
import type { AgentStartupShell } from '../../shared/agent-launch/startup/tui-agent-startup-shell'
import {
  quotePowerShellEscapedDoubleQuotedLiteral,
  quotePowerShellLiteral
} from '../../shared/shell/launch/powershell-native-argument'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import { resolveWindowsShellStartupFamily } from '../../shared/shell/launch/windows-terminal-shell'

/** ComSpec is no signal: every Windows shell inherits it. */
export function resolveWindowsCliShell(
  env: NodeJS.ProcessEnv,
  { promptMeansCmd = false }: { promptMeansCmd?: boolean } = {}
): AgentStartupShell {
  // The WSL CLI bridge sets this per call, so the caller is a Linux shell whatever the Windows shell setting.
  if (env.ORCA_CLI_WSL_DISTRO?.trim()) {
    return 'posix'
  }
  const configured = env.ORCA_TERMINAL_WINDOWS_SHELL ?? env.ORCA_WINDOWS_SHELL
  if (configured?.trim()) {
    return resolveWindowsShellStartupFamily(configured)
  }
  if (env.MSYSTEM) {
    return 'posix'
  }
  // cmd.exe sets PROMPT; PowerShell launched directly leaves it unset.
  if (env.PROMPT && (promptMeansCmd || !env.SHELL)) {
    return 'cmd'
  }
  return 'powershell'
}

// What PowerShell expands or ends a quote at, and what cmd.exe runs outside quotes.
const POWERSHELL_QUOTED_SPECIALS = /[$`"\u201C-\u201E]/
const CMD_OPERATORS = /[&|<>^\r\n]/

export function quoteCliCommandArgument(value: string): string {
  // Why: a leading `@` is PowerShell splatting, so it never stays bare.
  if (/^[a-zA-Z0-9._:/-][a-zA-Z0-9._:/@+-]*$/.test(value)) {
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
    // Why: single quotes keep `$`, backticks and `"` literal in PowerShell, but a cmd.exe misread
    // as PowerShell would run an operator outside them, so those values keep cmd-safe double quotes.
    return POWERSHELL_QUOTED_SPECIALS.test(value) && !CMD_OPERATORS.test(value)
      ? quotePowerShellLiteral(value)
      : quotePowerShellEscapedDoubleQuotedLiteral(value)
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
