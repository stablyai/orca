import path from 'node:path'
import {
  resolveRecordedStepPrefix,
  resolveWrapperProbePrefixArgs,
  type StepScriptTarget
} from '#shared/agent-launch/catalog/agent-executable-identity'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { TUI_AGENT_CONFIG } from '#shared/agent-launch/catalog/tui-agent-config'
import { unwrapAgentCommandSlice } from '#shared/agent-launch/startup/agent-command-setup-prefix'
import {
  findAgentExecutableIndex,
  isAgentExecutableToken
} from '#shared/agent-launch/startup/agent-executable-args'
import {
  tokenizeStartupCommand,
  type AgentStartupShell
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { extractLeadingEnvAssignments } from '#shared/shell/launch/command-environment'
import type { CommandTokenSpan } from '#shared/source-control/ai/generation/commit-message-prompt'
import { refuseStepLaunch } from './agent-launch-refusal'

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/
const POWERSHELL_ENV_ASSIGNMENT_RE = /^\$env:([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s
const CMD_SET_ASSIGNMENT_RE = /\bset\s+"([A-Za-z_][A-Za-z0-9_]*)=([^"]*)"/gi

export type ParsedInvocation = {
  sliceStart: number
  sliceEnd: number
  setupDirs: readonly string[]
  inner: string
  tokens: string[]
  spans: CommandTokenSpan[]
  programIndex: number
}

export type ConfiguredInvocationHead = {
  command: string
  wrapperPrefix: string[] | null
  env?: Record<string, string>
  invocation?: ParsedInvocation
  scriptRuntime?: string
}

export type LocatedInvocationHead = {
  invocation: ParsedInvocation
  headTokenCount: number
  wrapperPrefix: string[] | null
}

/** Git Bash preserves a backslash before ordinary characters inside double quotes; return that literal. */
function decodeWindowsGitBashQuotedLiteral(raw: string): string | null {
  if (raw.length < 3 || raw[0] !== '"' || raw.at(-1) !== '"') {
    return null
  }
  const inner = raw.slice(1, -1)
  if (inner.includes('"')) {
    return null
  }
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index]
    const code = char.charCodeAt(0)
    if (code < 0x20 || code === 0x7f || char === '$' || char === '`') {
      return null
    }
    if (char === '\\') {
      const next = inner[index + 1]
      if (next === undefined || next === '$' || next === '`' || next === '"' || next === '\\') {
        return null
      }
    }
  }
  return inner
}

function normalizeWindowsRoleTokens(args: {
  invocationTokens: string[]
  inner: string
  spans: readonly CommandTokenSpan[]
  programIndex: number
  configured: ConfiguredInvocationHead | undefined
}): Set<number> {
  const { invocationTokens, inner, spans, programIndex, configured } = args
  const normalized = new Set<number>()
  const roleCount = configured
    ? 1 + (configured.wrapperPrefix?.length ?? 0)
    : invocationTokens.length - programIndex
  for (let offset = 0; offset < roleCount; offset += 1) {
    const tokenIndex = programIndex + offset
    if (tokenIndex >= invocationTokens.length) {
      break
    }
    const span = spans[tokenIndex]
    if (span.shellExpands || span.unquotedShellSyntax) {
      continue
    }
    const literal = decodeWindowsGitBashQuotedLiteral(inner.slice(span.start, span.end))
    if (literal === null) {
      continue
    }
    invocationTokens[tokenIndex] = literal
    normalized.add(tokenIndex)
  }
  return normalized
}

export function parseInvocation(
  command: string,
  shell: AgentStartupShell,
  options: { platform: NodeJS.Platform; configured: ConfiguredInvocationHead }
): ParsedInvocation {
  const slice = unwrapAgentCommandSlice(command, shell)
  if (slice.unsafeSetupDir) {
    refuseStepLaunch('setup directory cannot be resolved statically')
  }
  return parseCommandSlice(command, shell, options, slice)
}

function parseCommandSlice(
  command: string,
  shell: AgentStartupShell,
  options: { platform: NodeJS.Platform; configured?: ConfiguredInvocationHead },
  slice: { start: number; end: number; setupDirs: readonly string[] } = {
    start: 0,
    end: command.length,
    setupDirs: []
  }
): ParsedInvocation {
  const inner = command.slice(slice.start, slice.end)
  if (!inner.trim()) {
    refuseStepLaunch('launch command has no executable invocation')
  }
  const parsed = tokenizeStartupCommand(inner, shell)
  if (!parsed.ok) {
    refuseStepLaunch('launch command is invalid')
  }
  const { tokens, spans } = parsed
  if (tokens.length === 0) {
    refuseStepLaunch('launch command has no executable invocation')
  }
  for (let index = 0; index <= tokens.length; index += 1) {
    const gapStart = index === 0 ? 0 : spans[index - 1].end
    const gapEnd = index === tokens.length ? inner.length : spans[index].start
    if (!/^[ \t]*$/.test(inner.slice(gapStart, gapEnd))) {
      refuseStepLaunch('launch command contains unsupported shell syntax')
    }
  }
  let programIndex = shell === 'powershell' && tokens[0] === '&' ? 1 : 0
  if (shell === 'posix') {
    while (programIndex < tokens.length && ENV_ASSIGNMENT_RE.test(tokens[programIndex])) {
      programIndex += 1
    }
  }
  if (programIndex >= tokens.length) {
    refuseStepLaunch('launch command has no executable invocation')
  }
  const normalized =
    options.platform === 'win32' && shell === 'posix'
      ? normalizeWindowsRoleTokens({
          invocationTokens: tokens,
          inner,
          spans,
          programIndex,
          configured: options.configured
        })
      : new Set<number>()
  for (let index = 0; index < tokens.length; index += 1) {
    const span = spans[index]
    if (tokens[index] === '--%' && inner.slice(span.start, span.end) === '--%') {
      refuseStepLaunch('launch command uses unsupported PowerShell literal syntax')
    }
    if (span.divergesFromShell) {
      const callOperator = shell === 'powershell' && index === 0 && tokens[index] === '&'
      if (!callOperator && !normalized.has(index)) {
        refuseStepLaunch('launch command contains unsupported shell syntax')
      }
    }
  }
  return {
    sliceStart: slice.start,
    sliceEnd: slice.end,
    setupDirs: slice.setupDirs,
    inner,
    tokens,
    spans,
    programIndex
  }
}

export function resolveInvocationCwd(
  setupDirs: readonly string[],
  baseCwd: string | undefined
): string | undefined {
  let cwd = baseCwd
  for (const dir of setupDirs) {
    if (path.isAbsolute(dir)) {
      cwd = dir
    } else if (cwd) {
      cwd = path.resolve(cwd, dir)
    } else {
      refuseStepLaunch('setup directory requires a launch cwd')
    }
  }
  return cwd
}

export function readPrefixEnvAssignments(
  command: string,
  sliceStart: number,
  shell: AgentStartupShell
): Record<string, string> {
  const prefix = command.slice(0, sliceStart)
  if (!prefix.trim()) {
    return {}
  }
  const assignments: Record<string, string> = {}
  if (shell === 'cmd') {
    for (const match of prefix.matchAll(CMD_SET_ASSIGNMENT_RE)) {
      assignments[match[1]] = match[2]
    }
    return assignments
  }
  const parsed = tokenizeStartupCommand(prefix, shell)
  if (!parsed.ok) {
    refuseStepLaunch('launch command setup prefix is invalid')
  }
  for (const token of parsed.tokens) {
    if (shell === 'powershell') {
      const match = POWERSHELL_ENV_ASSIGNMENT_RE.exec(token)
      if (match) {
        assignments[match[1]] = match[2]
      }
      continue
    }
    if (ENV_ASSIGNMENT_RE.test(token)) {
      const eqIndex = token.indexOf('=')
      assignments[token.slice(0, eqIndex)] = token.slice(eqIndex + 1)
    }
  }
  return assignments
}

export function configuredInvocationHead(
  agent: TuiAgent,
  agentCommand: string | undefined,
  platform: NodeJS.Platform,
  shell: AgentStartupShell,
  stepScriptTarget?: StepScriptTarget
): ConfiguredInvocationHead {
  if (!agentCommand?.trim()) {
    return { command: TUI_AGENT_CONFIG[agent].detectCmd, wrapperPrefix: null }
  }
  // Saved commands use the launch shell's quoting but cannot include workspace setup commands.
  const invocation = parseCommandSlice(agentCommand, shell, { platform })
  const { tokens, programIndex } = invocation
  const command = tokens[programIndex]
  const args = tokens.slice(programIndex + 1)
  const wrapperPrefix = stepScriptTarget
    ? resolveRecordedStepPrefix(command, args, stepScriptTarget)
    : resolveWrapperProbePrefixArgs(command, args)
  if (!command || /[\0\r\n]/.test(agentCommand) || (stepScriptTarget && !wrapperPrefix)) {
    refuseStepLaunch('configured agent command is invalid')
  }
  const configured = {
    command,
    wrapperPrefix,
    ...(stepScriptTarget ? { scriptRuntime: stepScriptTarget.runtime } : {}),
    ...(shell === 'posix' && programIndex > 0
      ? { env: extractLeadingEnvAssignments(tokens).env }
      : {}),
    invocation
  }
  locateInvocationHead(invocation, shell, agent, configured)
  return configured
}

export function locateInvocationHead(
  invocation: ParsedInvocation,
  shell: AgentStartupShell,
  agent: TuiAgent,
  configured: ConfiguredInvocationHead
): LocatedInvocationHead {
  const { tokens, spans, programIndex } = invocation
  if (configured.invocation) {
    const expectedTokens = [configured.command, ...(configured.wrapperPrefix ?? [])]
    if (tokens.length < programIndex + expectedTokens.length) {
      refuseStepLaunch('launch command does not match the configured agent command')
    }
    for (let offset = 0; offset < expectedTokens.length; offset += 1) {
      if (tokens[programIndex + offset] !== expectedTokens[offset]) {
        refuseStepLaunch('launch command does not match the configured agent command')
      }
    }
    for (let offset = 0; offset < expectedTokens.length; offset += 1) {
      const tokenIndex = programIndex + offset
      const span = spans[tokenIndex]
      if (span.shellExpands || span.unquotedShellSyntax) {
        refuseStepLaunch('launch command executable syntax is unsupported')
      }
      if (/[\0\r\n]/.test(tokens[tokenIndex])) {
        refuseStepLaunch('launch command executable contains control characters')
      }
    }
    return {
      invocation,
      headTokenCount: expectedTokens.length,
      wrapperPrefix: configured.wrapperPrefix
    }
  }
  const detectCmd = TUI_AGENT_CONFIG[agent].detectCmd
  const index = findAgentExecutableIndex(tokens, shell, (token) =>
    isAgentExecutableToken(token, [detectCmd])
  )
  if (index === -1) {
    refuseStepLaunch('launch command does not invoke the configured agent at command position')
  }
  if (index !== programIndex) {
    refuseStepLaunch('launch command wraps the configured agent with unsupported syntax')
  }
  const span = spans[index]
  if (span.shellExpands || span.unquotedShellSyntax || /[\0\r\n]/.test(tokens[index])) {
    refuseStepLaunch('launch command executable syntax is unsupported')
  }
  return {
    invocation,
    headTokenCount: 1,
    wrapperPrefix: null
  }
}
