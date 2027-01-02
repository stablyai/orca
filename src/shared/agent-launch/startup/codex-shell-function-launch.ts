import { win32 as pathWin32 } from 'node:path'
import {
  CODEX_SHELL_FUNCTION_BINARY_ENV,
  CODEX_SHELL_FUNCTION_HELPER_NAME
} from '../../shell/launch/agents/codex-shell-function'
import { extractLeadingEnvAssignments } from '../../shell/launch/command-environment'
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

type RouteCodexShellFunctionOptions = {
  /** Scope ORCA_CODEX_BINARY inline to the command (for sequenced child shells). */
  inlineBinaryEnv?: boolean
}

function lastPosixSimpleCommandSegment(prefix: string): string {
  let quote: "'" | '"' | null = null
  let isAnsi = false
  let segmentStart = 0
  for (let index = 0; index < prefix.length; index += 1) {
    const ch = prefix[index]
    if (ch === '\\' && (quote !== "'" || isAnsi)) {
      index += 1
      continue
    }
    if (quote ? ch === quote : ch === "'" || ch === '"') {
      quote = quote ? null : ch === "'" ? "'" : '"'
      isAnsi = quote === "'" && prefix[index - 1] === '$'
    } else if (!quote && /[;&|\n\r]/.test(ch)) {
      segmentStart = index + 1
    }
  }
  return prefix.slice(segmentStart)
}

/** Reject unwrapped POSIX prefixes containing an external command (e.g. `env -u ...`) because
 *  external commands cannot invoke a shell function. */
function hasExternalCommandInPosixPrefix(prefix: string): boolean {
  const segment = lastPosixSimpleCommandSegment(prefix).trim()
  if (!segment) {
    return false
  }
  const parsed = tokenizeStartupCommand(segment, 'posix')
  if (!parsed.ok) {
    return true
  }
  return extractLeadingEnvAssignments(parsed.tokens).rest.length > 0
}

function isAbsoluteCodexPath(executable: string, shell: AgentStartupShell): boolean {
  if (shell === 'powershell') {
    return pathWin32.isAbsolute(executable)
  }
  // POSIX covers macOS/Linux/WSL (`/path/to/codex`) and Windows Git Bash (`/c/.../codex.exe` or `C:\...\codex.exe`).
  return executable.startsWith('/') || /^[A-Za-z]:[\\/]/.test(executable)
}

/** Route an absolute-path Codex launch through Orca's `__orca_codex_launch` shell function so it
 *  gets clipboard scoping, identity policy, `--no-daemon`, and image previews without being
 *  shadowed by a user's `codex` function or alias. */
export function routeCodexLaunchThroughShellFunction(
  command: string,
  shell: AgentStartupShell,
  options?: RouteCodexShellFunctionOptions
): RoutedCodexShellFunctionLaunch | null {
  if (shell === 'cmd') {
    return null
  }
  const slice = unwrapAgentCommandSlice(command, shell)
  if (shell === 'posix' && hasExternalCommandInPosixPrefix(command.slice(0, slice.start))) {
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
  const inlinePrefix = options?.inlineBinaryEnv
    ? shell === 'powershell'
      ? `$env:${CODEX_SHELL_FUNCTION_BINARY_ENV}=${quoteStartupArg(executable, 'powershell')}; `
      : `${CODEX_SHELL_FUNCTION_BINARY_ENV}=${quoteStartupArg(executable, 'posix')} `
    : ''
  return {
    binary: executable,
    command: `${command.slice(0, replaceStart)}${inlinePrefix}${CODEX_SHELL_FUNCTION_HELPER_NAME}${command.slice(replaceEnd)}`
  }
}

/** Read an inline `ORCA_CODEX_BINARY=...` target from a sequenced Codex helper command. */
export function extractInlineCodexShellFunctionBinary(
  command: string,
  shell: AgentStartupShell
): string | null {
  if (shell === 'cmd') {
    return null
  }
  const slice = unwrapAgentCommandSlice(command, shell)
  const prefix = command.slice(0, slice.start)
  if (shell === 'powershell') {
    const match = new RegExp(`\\$env:${CODEX_SHELL_FUNCTION_BINARY_ENV}=([^;]+);[ \\t]*$`).exec(
      prefix
    )
    if (!match) {
      return null
    }
    const parsed = tokenizeStartupCommand(match[1].trim(), 'powershell')
    return parsed.ok && parsed.tokens.length === 1 ? (parsed.tokens[0] ?? null) : null
  }
  const parsed = tokenizeStartupCommand(lastPosixSimpleCommandSegment(prefix), 'posix')
  if (!parsed.ok) {
    return null
  }
  const { env } = extractLeadingEnvAssignments(parsed.tokens)
  return env?.[CODEX_SHELL_FUNCTION_BINARY_ENV] ?? null
}

/** Undo `__orca_codex_launch` routing when a launch falls back to an unwrapped shell or older daemon. */
export function restoreCodexShellFunctionBinary(
  command: string,
  binary: string,
  shell: 'posix' | 'powershell' = 'powershell'
): string {
  const slice = unwrapAgentCommandSlice(command, shell)
  const invocation = command.slice(slice.start, slice.end)
  const parsed = tokenizeStartupCommand(invocation, shell)
  if (!parsed.ok || parsed.tokens[0] !== CODEX_SHELL_FUNCTION_HELPER_NAME) {
    return command
  }
  const span = parsed.spans[0]
  if (!span) {
    return command
  }
  const replacement =
    shell === 'powershell'
      ? `& ${quoteStartupArg(binary, 'powershell')}`
      : quoteStartupArg(binary, 'posix')
  return `${command.slice(0, slice.start + span.start)}${replacement}${command.slice(slice.start + span.end)}`
}
