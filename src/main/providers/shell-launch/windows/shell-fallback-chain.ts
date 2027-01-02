import { win32 as pathWin32 } from 'node:path'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  quoteStartupArg,
  tokenizeStartupCommand
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import {
  POWERSHELL_TYPOGRAPHIC_SINGLE_QUOTES,
  quotePowerShellLiteral
} from '#shared/shell/launch/powershell-native-argument'
import { POWERSHELL_AGENT_WRAPPER_NAMES } from '#shared/shell/launch/agents/powershell-agent-wrappers'
import { CODEX_SHELL_FUNCTION_BINARY_ENV } from '#shared/shell/launch/agents/codex-shell-function'
import { restoreCodexShellFunctionBinary } from '#shared/agent-launch/startup/codex-shell-function-launch'
import { POWERSHELL_PROGRAM_CALL_OPERATOR } from '#shared/agent-launch/startup/powershell-call-operator'
import { escapeWindowsPowerShellPrompt } from '#shared/agent-launch/startup/windows-powershell-prompt-quotes'
import { stripSubmitTerminator } from '#shared/shell/launch/startup-command-staging'
import { CMD_EXE_COMMAND_LINE_MAX_CHARS, resolveWindowsShellLaunchArgs } from './shell-args'
import type { WindowsShellWslContext } from './shell-args'
import {
  resolveWindowsPowerShellSpawnChain,
  type WindowsPowerShellResolveOptions
} from './powershell-executable'

export type WindowsShellSpawnAttempt = {
  shellPath: string
  shellArgs: string[]
  effectiveCwd: string
  validationCwd: string
  startupCommandDeliveredInShellArgs: boolean
  /** Extra variables shellArgs reads; add them to this shell's spawn only. */
  spawnEnv?: Record<string, string>
  /** Set when this shell needs a different startup line than the requested one; deliver it instead. */
  startupCommand?: string
}

const POWERSHELL_PLAIN_WORD = new RegExp(
  `^[^'"\`$@,${POWERSHELL_TYPOGRAPHIC_SINGLE_QUOTES}\u201C\u201D\u201E]+$`
)
// Inside PowerShell double quotes only `"`, the backtick escape and `$` expansion are special.
const POWERSHELL_PLAIN_DOUBLE_QUOTED = /^[^"`$\u201C\u201D\u201E]+$/
// A pane also defines `omp` (getPowerShellOmpShellWrapper).
const PANE_ESCAPING_WRAPPERS = [...POWERSHELL_AGENT_WRAPPER_NAMES, 'omp']
const CMD_BARE_WORD = /^[^\s"%^&|<>()]+$/

/** Re-quote a PowerShell startup line for cmd.exe when it is a plain argv line: bare words and
 * quotePowerShellLiteral literals (plus plain double-quoted words after `& `), with `& ` before a quoted program.
 * Null for anything PowerShell evaluates. */
export function convertPowerShellStartupCommandToCmd(command: string): string | null {
  // Cheap early exit before tokenizing; the converted length is checked again below.
  // Multi-line input is typed line by line into cmd.exe; joining it into one line changes what runs.
  if (
    command.length > CMD_EXE_COMMAND_LINE_MAX_CHARS ||
    /[\r\n]/.test(stripSubmitTerminator(command))
  ) {
    return null
  }
  const callOperator = POWERSHELL_PROGRAM_CALL_OPERATOR.exec(command)?.[0] ?? ''
  const line = command.slice(callOperator.length)
  const tokenized = tokenizeStartupCommand(line, 'powershell')
  if (!tokenized.ok || tokenized.tokens.length === 0) {
    return null
  }
  const words: string[] = []
  for (const [index, token] of tokenized.tokens.entries()) {
    const span = tokenized.spans[index]
    const raw = line.slice(span.start, span.end)
    const bare = raw === token && POWERSHELL_PLAIN_WORD.test(raw) && raw !== '--%'
    const literal = raw.startsWith("'") && raw === quotePowerShellLiteral(token)
    // A double-quoted word without `$` or escapes is literal; only `&` lines need it converted, cmd runs the rest as-is.
    const doubleQuoted =
      callOperator !== '' && raw === `"${token}"` && POWERSHELL_PLAIN_DOUBLE_QUOTED.test(token)
    // Without `&`, PowerShell treats a quoted first word as a string value, not a program.
    if (
      span.divergesFromShell ||
      !(bare || doubleQuoted || (literal && (index > 0 || callOperator)))
    ) {
      return null
    }
    words.push(CMD_BARE_WORD.test(token) ? token : quoteStartupArg(token, 'cmd'))
  }
  const converted = words.join(' ')
  // cmd quoting can lengthen `%` and `"`; a line cmd.exe cannot run keeps main's unconverted form.
  return converted.length > CMD_EXE_COMMAND_LINE_MAX_CHARS ? null : converted
}

function toAttempt(
  shellPath: string,
  cwd: string,
  defaultCwd: string,
  wslContext: WindowsShellWslContext | undefined,
  startupCommand: string | undefined
): WindowsShellSpawnAttempt {
  const resolved = resolveWindowsShellLaunchArgs(
    shellPath,
    cwd,
    defaultCwd,
    wslContext,
    startupCommand
  )
  return {
    shellPath,
    shellArgs: resolved.shellArgs,
    effectiveCwd: resolved.effectiveCwd,
    validationCwd: resolved.validationCwd,
    startupCommandDeliveredInShellArgs: resolved.startupCommandDeliveredInShellArgs === true,
    ...(resolved.spawnEnv ? { spawnEnv: resolved.spawnEnv } : {})
  }
}

function startupCommandForShell(
  shellPath: string,
  command: string,
  launchAgent: TuiAgent | undefined,
  codexBinary?: string
): string {
  const shell = pathWin32.basename(shellPath).toLowerCase()
  if (shell === 'cmd.exe') {
    // The line was quoted for PowerShell; cmd.exe would pass its single quotes through literally.
    const restored = codexBinary ? restoreCodexShellFunctionBinary(command, codexBinary) : command
    return convertPowerShellStartupCommandToCmd(restored) ?? restored
  }
  if (shell === 'powershell.exe' || shell === 'pwsh.exe') {
    return escapeWindowsPowerShellPrompt(command, launchAgent, PANE_ESCAPING_WRAPPERS, shell)
  }
  return command
}

/** Requested PowerShell → inbox PowerShell → cmd.exe, with absolute ConPTY-safe paths and per-shell argv.
 * Store alias stubs fail CreateProcessW (5); non-PowerShell requests retain their single-shell path. */
export function buildWindowsPowerShellSpawnAttempts(args: {
  shellPath: string
  cwd: string
  defaultCwd: string
  wslContext?: WindowsShellWslContext
  startupCommand?: string
  /** Set when Orca built the line to launch this agent. */
  launchAgent?: TuiAgent
  /** Routed full-path Codex binary; restored if the launch falls back to `cmd.exe`. */
  codexBinary?: string
  resolveOptions?: WindowsPowerShellResolveOptions
}): WindowsShellSpawnAttempt[] {
  const basename = pathWin32.basename(args.shellPath).toLowerCase()
  if (basename !== 'pwsh.exe' && basename !== 'powershell.exe') {
    return []
  }
  const codexBinary =
    args.codexBinary ?? args.resolveOptions?.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]
  const chain = resolveWindowsPowerShellSpawnChain(args.shellPath, args.resolveOptions)
  return chain.map((candidate) => {
    const startupCommand =
      args.startupCommand &&
      startupCommandForShell(candidate, args.startupCommand, args.launchAgent, codexBinary)
    const attempt = toAttempt(candidate, args.cwd, args.defaultCwd, args.wslContext, startupCommand)
    return startupCommand === args.startupCommand ? attempt : { ...attempt, startupCommand }
  })
}

export function windowsAttemptEnv(
  env: Record<string, string>,
  attempt: Pick<WindowsShellSpawnAttempt, 'spawnEnv'> | undefined
): Record<string, string> {
  return attempt?.spawnEnv ? { ...env, ...attempt.spawnEnv } : env
}

/** The startup line for the attempt that spawned; a fallback shell may need its own quoting. */
export function windowsAttemptStartupCommand(
  attempts: readonly WindowsShellSpawnAttempt[],
  shellPath: string
): string | undefined {
  return attempts.find((attempt) => attempt.shellPath === shellPath)?.startupCommand
}
