import type { TuiAgent } from './tui-agent'
import { parseAgentCommand } from '../startup/agent-command-plan'
import { tokenizeCustomCommandTemplate } from '../../source-control/ai/generation/commit-message-prompt'

export type AgentExecutableStaticIdentity = {
  /** Any occurrence rejects the file even when CLI and identity markers are present. */
  readonly rejectMarkers: readonly string[]
  /** At least one marker must appear in the file. */
  readonly cliMarkers: readonly string[]
  /** At least one marker must appear in the file alongside a CLI marker. */
  readonly identityMarkers: readonly string[]
}

export type StepScriptTarget = {
  runtime: string
  executablePath: string
  scriptPath: string
}

export type AgentIdentityHomeExpansion = {
  command: boolean
  prefixArgs: readonly boolean[]
}

export type ParsedAgentIdentityOverride = {
  command: string
  prefixArgs: string[]
  env?: Record<string, string>
  /** Marks tilde paths whose leading ~ is shell-expanded at launch. Present only when a configured token starts with ~. */
  homeExpansion?: AgentIdentityHomeExpansion
}

const CONTROL_CHAR_PATTERN = /[\0\r\n]/
const ENV_ASSIGNMENT_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*=/
const SCRIPT_WRAPPER_RUNTIMES = new Set(['node', 'nodejs', 'bun', 'tsx', 'ts-node'])
const SHELL_BINARIES = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'fish',
  'ksh',
  'csh',
  'tcsh',
  'ash',
  'cmd',
  'powershell',
  'pwsh'
])
const SAFE_RUNTIME_BOOLEAN_FLAGS = new Set([
  '--no-warnings',
  '--no-deprecation',
  '--trace-warnings',
  '--enable-source-maps',
  '--experimental-strip-types',
  '--no-experimental-strip-types',
  '--experimental-vm-modules',
  '--smol',
  '--bun'
])
const SAFE_RUNTIME_VALUE_FLAGS = new Set([
  '--conditions',
  '--max-old-space-size',
  '--env-file',
  '--env-file-if-exists'
])

/** Read-only file markers that verify identity without spawning the candidate executable. */
const AGENT_EXECUTABLE_STATIC_IDENTITIES: Partial<Record<TuiAgent, AgentExecutableStaticIdentity>> =
  {
    step: {
      rejectMarkers: ['plumbing for distributed systems'],
      cliMarkers: ['AI coding assistant', 'step auth <command>'],
      identityMarkers: [
        '.stepcode/config.toml',
        '.stepcode\\config.toml',
        'STEP_CODING_AGENT_DIR',
        'Sign in with the Step account'
      ]
    }
  }

export function getAgentExecutableStaticIdentity(
  agent: TuiAgent
): AgentExecutableStaticIdentity | null {
  return AGENT_EXECUTABLE_STATIC_IDENTITIES[agent] ?? null
}

/** Parse a configured command override into a safe binary and optional prefix args for identity verification. */
export function parseAgentIdentityOverrideCommand(
  override: string | undefined,
  platform: NodeJS.Platform,
  stepScriptTarget?: StepScriptTarget
): ParsedAgentIdentityOverride | null {
  const trimmed = override?.trim()
  if (!trimmed || CONTROL_CHAR_PATTERN.test(trimmed)) {
    return null
  }
  // PowerShell needs `& "C:\path with spaces\step.exe"` to run a quoted path; the call operator is not the executable.
  const input = platform === 'win32' ? trimmed.replace(/^&\s+/, '') : trimmed
  const windowsPath = /^(?:["']?)(?:[A-Za-z]:[\\/]|\\\\)/.test(input)
  const backslash = platform === 'win32' || windowsPath ? 'literal' : 'escape'
  const parsed = parseAgentCommand('', input, backslash)
  if (
    !parsed.ok ||
    parsed.divergesFromShell ||
    parsed.binaryHasUnquotedShellSyntax ||
    CONTROL_CHAR_PATTERN.test(parsed.binary)
  ) {
    return null
  }
  const wrapperPrefix = stepScriptTarget
    ? resolveRecordedStepPrefix(parsed.binary, parsed.prefixArgs, stepScriptTarget)
    : resolveWrapperProbePrefixArgs(parsed.binary, parsed.prefixArgs)
  if (stepScriptTarget && !wrapperPrefix) {
    return null
  }
  const doubleDashIndex = parsed.prefixArgs.indexOf('--')
  const prefixArgs =
    wrapperPrefix ??
    (doubleDashIndex === -1 ? parsed.prefixArgs : parsed.prefixArgs.slice(0, doubleDashIndex))
  if (prefixArgs.some((arg) => CONTROL_CHAR_PATTERN.test(arg))) {
    return null
  }
  const homeExpansion = resolveHomeExpansion(
    input,
    backslash,
    parsed.binary,
    parsed.prefixArgs,
    prefixArgs
  )
  return {
    command: parsed.binary,
    prefixArgs,
    ...(parsed.env ? { env: parsed.env } : {}),
    ...(homeExpansion ? { homeExpansion } : {})
  }
}

function isTildePathArg(arg: string): boolean {
  return arg.startsWith('~/') || arg.startsWith('~\\')
}

function hasExpandableHomePrefix(raw: string, windowsPath: boolean): boolean {
  if (!raw.startsWith('~')) {
    return false
  }
  for (let index = 1; index < raw.length; index += 1) {
    const char = raw[index]
    if (char === '/') {
      return true
    }
    if (char === '\\') {
      return windowsPath
    }
    if (char === '"' || char === "'") {
      return false
    }
  }
  return false
}

function resolveHomeExpansion(
  input: string,
  backslash: 'escape' | 'literal',
  command: string,
  originalPrefixArgs: readonly string[],
  retainedPrefixArgs: readonly string[]
): AgentIdentityHomeExpansion | null {
  const commandHasTilde = isTildePathArg(command)
  const retainedHasTilde = originalPrefixArgs
    .slice(0, retainedPrefixArgs.length)
    .some(isTildePathArg)
  if (!commandHasTilde && !retainedHasTilde) {
    return null
  }
  const tokenized = tokenizeCustomCommandTemplate(input, backslash)
  if (!tokenized.ok) {
    return null
  }
  const binaryIndex = tokenized.tokens.length - originalPrefixArgs.length - 1
  if (binaryIndex < 0 || tokenized.tokens[binaryIndex] !== command) {
    return null
  }
  const expandsHome = (index: number): boolean => {
    const span = tokenized.spans[index]
    return (
      span !== undefined &&
      hasExpandableHomePrefix(input.slice(span.start, span.end), backslash === 'literal')
    )
  }
  return {
    command: commandHasTilde && expandsHome(binaryIndex),
    prefixArgs: originalPrefixArgs
      .slice(0, retainedPrefixArgs.length)
      .map((arg, offset) => isTildePathArg(arg) && expandsHome(binaryIndex + 1 + offset))
  }
}

export function normalizeCommandBasename(command: string): string {
  const base = command.split(/[\\/]/).pop() ?? command
  return base.toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/i, '')
}

export function isScriptWrapperRuntime(command: string): boolean {
  return SCRIPT_WRAPPER_RUNTIMES.has(normalizeCommandBasename(command))
}

export function isShellBinary(command: string): boolean {
  return SHELL_BINARIES.has(normalizeCommandBasename(command))
}

function resolveScriptRuntimePrefixArgs(
  runtime: string,
  prefixArgs: readonly string[]
): string[] | null {
  let index = 0
  while (index < prefixArgs.length) {
    const arg = prefixArgs[index]
    if (runtime === 'bun' && arg === 'run' && index + 1 < prefixArgs.length) {
      index += 1
      continue
    }
    if (arg === '--') {
      const scriptIndex = index + 1
      const script = prefixArgs[scriptIndex]
      return script && script.length > 0 && script !== '--'
        ? prefixArgs.slice(0, scriptIndex + 1)
        : null
    }
    if (!arg.startsWith('-')) {
      return arg.length > 0 ? prefixArgs.slice(0, index + 1) : null
    }
    if (SAFE_RUNTIME_BOOLEAN_FLAGS.has(arg)) {
      index += 1
      continue
    }
    const eqIndex = arg.indexOf('=')
    if (eqIndex > 0 && SAFE_RUNTIME_VALUE_FLAGS.has(arg.slice(0, eqIndex))) {
      index += 1
      continue
    }
    if (SAFE_RUNTIME_VALUE_FLAGS.has(arg) && index + 1 < prefixArgs.length) {
      index += 2
      continue
    }
    return null
  }
  return null
}

export function matchStepScriptTarget(
  command: string,
  args: readonly string[],
  target: StepScriptTarget
): string[] | null {
  if (
    command !== target.executablePath ||
    !SCRIPT_WRAPPER_RUNTIMES.has(target.runtime) ||
    isShellBinary(command) ||
    normalizeCommandBasename(command) === 'env'
  ) {
    return null
  }
  const prefix = resolveScriptRuntimePrefixArgs(target.runtime, args)
  return prefix?.at(-1) === target.scriptPath ? prefix : null
}

function resolveRecordedStepPrefix(
  command: string,
  args: readonly string[],
  target: StepScriptTarget
): string[] | null {
  if (normalizeCommandBasename(command) !== 'env') {
    return matchStepScriptTarget(command, args, target)
  }
  const index = args.findIndex((arg) => !ENV_ASSIGNMENT_PATTERN.test(arg))
  if (index === -1) {
    return null
  }
  const prefix = matchStepScriptTarget(args[index], args.slice(index + 1), target)
  return prefix ? [...args.slice(0, index + 1), ...prefix] : null
}

/** Return safe wrapper prefix args for static identity checks (e.g. `node --no-warnings /path/to/step.js`); reject shells and eval flags. */
export function resolveWrapperProbePrefixArgs(
  command: string,
  prefixArgs: readonly string[]
): string[] | null {
  if (prefixArgs.length === 0) {
    return null
  }
  const basename = normalizeCommandBasename(command)
  if (SCRIPT_WRAPPER_RUNTIMES.has(basename)) {
    return resolveScriptRuntimePrefixArgs(basename, prefixArgs)
  }
  if (basename !== 'env') {
    return null
  }
  let index = 0
  while (index < prefixArgs.length && ENV_ASSIGNMENT_PATTERN.test(prefixArgs[index])) {
    index += 1
  }
  const innerCommand = prefixArgs[index]
  if (!innerCommand || innerCommand.startsWith('-')) {
    return null
  }
  const innerBase = normalizeCommandBasename(innerCommand)
  if (innerBase === 'env' || SHELL_BINARIES.has(innerBase)) {
    return null
  }
  const innerPrefix = prefixArgs.slice(index + 1)
  if (SCRIPT_WRAPPER_RUNTIMES.has(innerBase)) {
    const scriptPrefix = resolveScriptRuntimePrefixArgs(innerBase, innerPrefix)
    return scriptPrefix ? [...prefixArgs.slice(0, index + 1), ...scriptPrefix] : null
  }
  return prefixArgs.slice(0, index + 1)
}
