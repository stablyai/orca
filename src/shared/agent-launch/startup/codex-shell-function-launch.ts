import { win32 as pathWin32 } from 'node:path'
import { unwrapAgentCommandSlice } from './agent-command-setup-prefix'
import { CODEX_EXECUTABLE } from './codex-startup-image-command'
import { startupProgramTokenIndex } from './powershell-call-operator'
import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'

type RoutedCodexShellFunctionLaunch = {
  binary: string
  command: string
}

const POSIX_ENV_UNSET_PREFIX_RE =
  /(?:^|&&[ \t]+)env(?:[ \t]+-u[ \t]+[A-Za-z_][A-Za-z0-9_]*)+[ \t]+$/

function isAbsoluteCodexPath(executable: string, shell: AgentStartupShell): boolean {
  if (shell === 'powershell') {
    return pathWin32.isAbsolute(executable)
  }
  // POSIX covers macOS/Linux/WSL (`/path/to/codex`) and Windows Git Bash (`/c/.../codex.exe` or `C:\...\codex.exe`).
  return executable.startsWith('/') || /^[A-Za-z]:[\\/]/.test(executable)
}

/** Route an absolute-path Codex launch through the interactive `codex` shell function so it gets
 *  remote-viewer clipboard scoping, identity policy, `--no-daemon`, and image previews at once. */
export function routeCodexLaunchThroughShellFunction(
  command: string,
  shell: AgentStartupShell
): RoutedCodexShellFunctionLaunch | null {
  if (shell === 'cmd') {
    return null
  }
  const slice = unwrapAgentCommandSlice(command, shell)
  // `env -u ...` runs an external binary and cannot invoke a shell function.
  if (shell === 'posix' && POSIX_ENV_UNSET_PREFIX_RE.test(command.slice(0, slice.start))) {
    return null
  }
  const invocation = command.slice(slice.start, slice.end)
  const parsed = tokenizeStartupCommand(invocation, shell)
  if (!parsed.ok || parsed.tokens.length === 0) {
    return null
  }
  const head = startupProgramTokenIndex(parsed.tokens, shell)
  const executable = parsed.tokens[head]
  const executableSpan = parsed.spans[head]
  if (!executable || !executableSpan) {
    return null
  }
  const basename = executable.split(/[\\/]/).at(-1) ?? ''
  if (
    !CODEX_EXECUTABLE.test(basename) ||
    !isAbsoluteCodexPath(executable, shell) ||
    executableSpan.divergesFromShell ||
    executableSpan.shellExpands ||
    /[\0\r\n]/.test(executable) ||
    parsed.spans.slice(head).some((span) => span.divergesFromShell) ||
    (shell === 'powershell' && parsed.tokens.includes('--%'))
  ) {
    return null
  }
  const replaceStart =
    slice.start +
    (shell === 'powershell' && head === 1 ? parsed.spans[0].start : executableSpan.start)
  const replaceEnd = slice.start + executableSpan.end
  return {
    binary: executable,
    command: `${command.slice(0, replaceStart)}codex${command.slice(replaceEnd)}`
  }
}

/** Undo PowerShell `codex` function routing when a Windows launch falls back to `cmd.exe`. */
export function restoreCodexShellFunctionBinary(command: string, binary: string): string {
  const match = /^([ \t]*)codex(?=[ \t]|$)/.exec(command)
  if (!match) {
    return command
  }
  return `${match[1]}& ${quoteStartupArg(binary, 'powershell')}${command.slice(match[0].length)}`
}
