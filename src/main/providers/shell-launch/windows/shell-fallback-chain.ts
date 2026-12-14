import { win32 as pathWin32 } from 'node:path'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { unwrapAgentCommandSlice } from '../../../../shared/agent-launch/startup/agent-command-setup-prefix'
import {
  quoteStartupArg,
  tokenizeStartupCommand
} from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import {
  POWERSHELL_TYPOGRAPHIC_SINGLE_QUOTES,
  quotePowerShellLiteral
} from '../../../../shared/shell/launch/powershell-native-argument'
import { isPowerShellEscapedArgvAgent } from '../../../../shared/shell/launch/agents/powershell-argv-agent-escaping'
import { POWERSHELL_PROGRAM_CALL_OPERATOR } from '../../../../shared/agent-launch/startup/powershell-call-operator'
import { stripSubmitTerminator } from '../../../../shared/shell/launch/startup-command-staging'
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
  /** Set when this shell needs a different startup line than the requested one; deliver it instead. */
  startupCommand?: string
}

const POWERSHELL_PLAIN_WORD = new RegExp(
  `^[^'"\`$@,${POWERSHELL_TYPOGRAPHIC_SINGLE_QUOTES}\u201C\u201D\u201E]+$`
)
// Inside PowerShell double quotes only `"`, the backtick escape and `$` expansion are special.
const POWERSHELL_PLAIN_DOUBLE_QUOTED = /^[^"`$\u201C\u201D\u201E]+$/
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

/** Route an Orca-built argv agent's args through `__OrcaEscapeNativeArgs` at the call site, so Windows PowerShell 5.1
 * keeps embedded quotes (#61481). Nothing global is defined; without the function (constrained language) the plain
 * call runs. Null for lines that are not a plain literal argv call, which keep their typed form. */
export function escapePowerShellAgentLaunchArgs(command: string, agent: TuiAgent): string | null {
  if (!isPowerShellEscapedArgvAgent(agent) || /[\r\n]/.test(stripSubmitTerminator(command))) {
    return null
  }
  const { start, end } = unwrapAgentCommandSlice(command, 'powershell')
  const invocation = command.slice(start, end)
  const callOperator = /^&\s+/.exec(invocation)?.[0] ?? ''
  const line = invocation.slice(callOperator.length)
  const tokenized = tokenizeStartupCommand(line, 'powershell')
  // A program without arguments has nothing to escape.
  if (!tokenized.ok || tokenized.tokens.length < 2) {
    return null
  }
  const literals: string[] = []
  for (const [index, token] of tokenized.tokens.entries()) {
    const span = tokenized.spans[index]
    const raw = line.slice(span.start, span.end)
    const literal = quotePowerShellLiteral(token)
    // Each token is re-quoted as a string, so only plain words and literals Orca itself quotes may be rebuilt exactly.
    const rebuildable =
      (raw === token && POWERSHELL_PLAIN_WORD.test(raw) && raw !== '--%') ||
      (raw === literal && (index > 0 || callOperator !== ''))
    if (span.divergesFromShell || !rebuildable) {
      return null
    }
    literals.push(literal)
  }
  const [program, ...args] = literals
  const lookup = `Get-Command ${program} -TotalCount 1`
  // Why `else` keeps the typed call: a user's function with named parameters binds `-i 'x'` only as typed, and a
  // splatted array passes `-i` positionally. Only a real executable is escaped, so a user's alias or function,
  // a .ps1 and Orca's own wrappers get the line as typed. `$?` and `$LASTEXITCODE` still report the agent's exit.
  const escaped =
    `if ((${lookup} -ErrorAction Ignore).CommandType -eq 'Application' -and (Test-Path Function:__OrcaEscapeNativeArgs)) ` +
    `{ $OrcaAgentArgs = @(${args.join(', ')}); ` +
    `$OrcaAgentArgs = @(__OrcaEscapeNativeArgs (${lookup}).Source $OrcaAgentArgs); & ${program} @OrcaAgentArgs } ` +
    `else { ${invocation} }`
  return `${command.slice(0, start)}${escaped}${command.slice(end)}`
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
    startupCommandDeliveredInShellArgs: resolved.startupCommandDeliveredInShellArgs === true
  }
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
  resolveOptions?: WindowsPowerShellResolveOptions
}): WindowsShellSpawnAttempt[] {
  const basename = pathWin32.basename(args.shellPath).toLowerCase()
  if (basename !== 'pwsh.exe' && basename !== 'powershell.exe') {
    return []
  }
  const chain = resolveWindowsPowerShellSpawnChain(args.shellPath, args.resolveOptions)
  return chain.map((candidate) => {
    // The line was quoted for PowerShell; cmd.exe would pass its single quotes through literally.
    const isCmd = pathWin32.basename(candidate).toLowerCase() === 'cmd.exe'
    const cmdStartupCommand =
      args.startupCommand && isCmd
        ? convertPowerShellStartupCommandToCmd(args.startupCommand)
        : null
    // Typed form only: readers of the requested line (agent recognition, resume) keep the plain one.
    const escapedStartupCommand =
      args.startupCommand && args.launchAgent && !isCmd
        ? escapePowerShellAgentLaunchArgs(args.startupCommand, args.launchAgent)
        : null
    const startupCommand = cmdStartupCommand ?? escapedStartupCommand
    const attempt = toAttempt(
      candidate,
      args.cwd,
      args.defaultCwd,
      args.wslContext,
      startupCommand ?? args.startupCommand
    )
    return startupCommand ? { ...attempt, startupCommand } : attempt
  })
}

/** The startup line for the attempt that spawned; a fallback shell may need its own quoting. */
export function windowsAttemptStartupCommand(
  attempts: readonly WindowsShellSpawnAttempt[],
  shellPath: string
): string | undefined {
  return attempts.find((attempt) => attempt.shellPath === shellPath)?.startupCommand
}
