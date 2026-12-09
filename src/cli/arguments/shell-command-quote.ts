import { quoteWindowsCmdArgument } from '@orca/process-host/windows-command-line'
import type { AgentStartupShell } from '../../shared/agent-launch/startup/tui-agent-startup-shell'
import { quotePowerShellLiteral } from '../../shared/shell/launch/powershell-native-argument'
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

const UNQUOTED_ARGUMENT = /^[a-zA-Z0-9._:/@-]+$/

export function formatPairedEnvironmentSelector(name: string): string {
  if (UNQUOTED_ARGUMENT.test(name)) {
    return `--environment ${name}`
  }
  const shell =
    process.platform === 'win32'
      ? resolveWindowsCliShell(process.env, { promptMeansCmd: true })
      : 'posix'
  const quote = {
    cmd: quoteWindowsCmdArgument,
    powershell: quotePowerShellLiteral,
    posix: quotePosixShell
  }[shell]
  return `--environment ${quote(name)}`
}

export function quoteCliCommandArgument(value: string): string {
  if (UNQUOTED_ARGUMENT.test(value)) {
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
    return /[$`"\u201C-\u201E]/.test(value) && !/[&|<>^\r\n]/.test(value)
      ? quotePowerShellLiteral(value)
      : `"${value.replace(/"/g, '\\"')}"`
  }
  return quotePosixShell(value)
}
