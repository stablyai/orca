import type { TuiAgent } from './tui-agent'
import { parseAgentCommand } from '../startup/agent-command-plan'
import { stripAnsiEscapeSequences } from '../../terminal/protocol/escape/ansi-escape-sequences'

export type AgentExecutableIdentityProbe = {
  /** Arguments passed to a resolved executable to verify its identity without starting a session. */
  readonly args: readonly string[]
  /** Return true only when stdout/stderr proves the executable is this agent. */
  readonly matchesOutput: (output: string) => boolean
}

export type ParsedAgentIdentityOverride = {
  command: string
  prefixArgs: string[]
  env?: Record<string, string>
}

const SMALLSTEP_HELP_MARKER = /\bplumbing for distributed systems\b/i
const STEP_CODE_CLI_MARKER = /\bAI coding assistant\b|\bstep\s+auth\s+<command>/i
const STEP_CODE_IDENTITY_MARKER =
  /\.stepcode(?:\/|\\)config\.toml\b|\bSTEP_CODING_AGENT_DIR\b|\bSign in with the Step account\b|--provider\b[^\n]*\(default:\s*step\)/i
const CONTROL_CHAR_PATTERN = /[\0\r\n]/
// Inline eval flags in wrapper commands (e.g. `node -e ...`) must never execute during passive detection.
const UNSAFE_WRAPPER_FLAGS = new Set(['-e', '--eval', '-c', '-p', '--print'])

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
  const parsed = parseAgentCommand(
    '',
    input,
    platform === 'win32' || windowsPath ? 'literal' : 'escape'
  )
  if (
    !parsed.ok ||
    parsed.divergesFromShell ||
    parsed.binaryHasUnquotedShellSyntax ||
    CONTROL_CHAR_PATTERN.test(parsed.binary)
  ) {
    return null
  }
  const doubleDashIndex = parsed.prefixArgs.indexOf('--')
  const prefixArgs =
    doubleDashIndex === -1 ? parsed.prefixArgs : parsed.prefixArgs.slice(0, doubleDashIndex)
  if (prefixArgs.some((arg) => CONTROL_CHAR_PATTERN.test(arg))) {
    return null
  }
  return {
    command: parsed.binary,
    prefixArgs,
    ...(parsed.env ? { env: parsed.env } : {})
  }
}

/** Wrapper invocations like `node /path/to/step.js` need their target script passed before `--help`. */
export function canProbeOverrideWithPrefixArgs(prefixArgs: readonly string[]): boolean {
  return (
    prefixArgs.length > 0 &&
    !prefixArgs[0].startsWith('-') &&
    !prefixArgs.some((arg) => UNSAFE_WRAPPER_FLAGS.has(arg))
  )
}
