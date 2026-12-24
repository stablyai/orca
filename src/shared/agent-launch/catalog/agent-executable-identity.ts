import type { TuiAgent } from './tui-agent'
import { parseAgentCommand } from '../startup/agent-command-plan'
import { tokenizeCustomCommandTemplate } from '../../source-control/ai/generation/commit-message-prompt'
import { stripAnsiEscapeSequences } from '../../terminal/protocol/escape/ansi-escape-sequences'

export type AgentExecutableIdentityProbe = {
  /** Arguments passed to a resolved executable to verify its identity without starting a session. */
  readonly args: readonly string[]
  /** Return true only when stdout/stderr proves the executable is this agent. */
  readonly matchesOutput: (output: string) => boolean
}

export type AgentIdentityHomeExpansion = {
  command: boolean
  prefixArgs: readonly boolean[]
}

export type ParsedAgentIdentityOverride = {
  command: string
  prefixArgs: string[]
  env?: Record<string, string>
  /** Marks tilde paths whose leading ~ is shell-expanded at launch. Present only when a probed token starts with ~. */
  homeExpansion?: AgentIdentityHomeExpansion
}

const SMALLSTEP_HELP_MARKER = /\bplumbing for distributed systems\b/i
const STEP_CODE_CLI_MARKER = /\bAI coding assistant\b|\bstep\s+auth\s+<command>/i
const STEP_CODE_IDENTITY_MARKER =
  /\.stepcode(?:\/|\\)config\.toml\b|\bSTEP_CODING_AGENT_DIR\b|\bSign in with the Step account\b|--provider\b[^\n]*\(default:\s*step\)/i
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

/** Distinguish StepFun Step Code from Smallstep's `step` CLI and unrelated agents sharing the Pi help template. */
export function isStepCodeHelpOutput(output: string): boolean {
  const clean = stripAnsiEscapeSequences(output)
  if (!clean || SMALLSTEP_HELP_MARKER.test(clean)) {
    return false
  }
  return STEP_CODE_CLI_MARKER.test(clean) && STEP_CODE_IDENTITY_MARKER.test(clean)
}

const AGENT_EXECUTABLE_IDENTITY_PROBES: Partial<Record<TuiAgent, AgentExecutableIdentityProbe>> = {
  step: {
    args: ['--help'],
    matchesOutput: isStepCodeHelpOutput
  }
}

export function getAgentExecutableIdentityProbe(
  agent: TuiAgent
): AgentExecutableIdentityProbe | null {
  return AGENT_EXECUTABLE_IDENTITY_PROBES[agent] ?? null
}

/** Parse a configured command override into a safe binary and optional prefix args for identity probing. */
export function parseAgentIdentityOverrideCommand(
  override: string | undefined,
  platform: NodeJS.Platform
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
  const wrapperPrefix = resolveWrapperProbePrefixArgs(parsed.binary, parsed.prefixArgs)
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

function normalizeCommandBasename(command: string): string {
  const base = command.split(/[\\/]/).pop() ?? command
  return base.toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/i, '')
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

/** Return safe wrapper prefix args for probing (e.g. `node --no-warnings /path/to/step.js`); reject shells and eval flags. */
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
