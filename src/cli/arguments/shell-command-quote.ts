import { quoteWindowsCmdArgument } from '@orca/process-host/windows-command-line'
import {
  quoteStartupArg,
  type AgentStartupShell
} from '../../shared/agent-launch/startup/tui-agent-startup-shell'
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

export function quoteCliCommandArgument(value: string): string {
  // Why: a leading `@` is PowerShell splatting, so it never stays bare.
  if (/^[a-zA-Z0-9._:/-][a-zA-Z0-9._:/@+-]*$/.test(value)) {
    return value
  }
  if (process.platform === 'win32') {
    const shell = resolveWindowsCliShell(process.env)
    if (shell === 'cmd') {
      return quoteWindowsCmdArgument(value.replace(/[\r\n]+/g, ' '))
    }
    if (shell === 'posix') {
      return value.includes('\\') ? quoteStartupArg(value, 'posix') : quotePosixShell(value)
    }
    // Why: single quotes keep `$`, backticks and `"` literal in PowerShell, but a cmd.exe misread
    // as PowerShell would run an operator outside them, so those values keep cmd-safe double quotes.
    return /[$`"\u201C-\u201E]/.test(value) && !/[&|<>^\r\n]/.test(value)
      ? quotePowerShellLiteral(value)
      : quotePowerShellEscapedDoubleQuotedLiteral(value)
  }
  return value.includes('\\') ? quoteStartupArg(value, 'posix') : quotePosixShell(value)
}
