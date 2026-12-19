// Security boundary: Orca-managed session-scoped approvals for ACP permission prompts.
// Prefix grants apply only to single shell-metacharacter-free commands with non-destructive
// subcommands bound to (cwd, bypassSandbox); everything else falls back to exact matching.
import type { AcpRequestPresentation } from '../acp-dialects/acp-dialect'
import type { RequestPermissionRequest } from '../generated/acp-protocol.generated'
import {
  COMMAND_INPUT_KEYS,
  CWD_INPUT_KEYS,
  readConsistentStringField
} from './acp-antigravity-worker-orchestration-approval'

export const ACP_SESSION_ALLOW_OPTION_ID = 'allowForSession'
const ACP_SESSION_ALLOW_LABEL = 'Allow for this session'

const MCP_SERVER_KEYS = ['ServerName', 'server_name', 'serverName'] as const
const MCP_TOOL_KEYS = ['ToolName', 'tool_name', 'toolName'] as const
const BYPASS_SANDBOX_KEYS = ['BypassSandbox', 'bypass_sandbox', 'bypassSandbox'] as const

const SHELL_UNSAFE_CHARS = /[\0\r\n;|&<>`$(){}*?!%^~\\'"=]/
const SAFE_EXECUTABLE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const SAFE_SUBCOMMAND_TOKEN = /^[a-z][a-z0-9-]*$/

// Interpreters, shells, wrappers, and destructive tools never receive prefix-wide session grants.
const EXCLUDED_PREFIX_EXECUTABLES = new Set([
  'sh',
  'bash',
  'zsh',
  'csh',
  'tcsh',
  'ksh',
  'dash',
  'fish',
  'cmd',
  'cmd.exe',
  'powershell',
  'powershell.exe',
  'pwsh',
  'pwsh.exe',
  'node',
  'deno',
  'bun',
  'python',
  'python3',
  'perl',
  'ruby',
  'php',
  'lua',
  'awk',
  'sed',
  'env',
  'sudo',
  'su',
  'doas',
  'xargs',
  'eval',
  'exec',
  'ssh',
  'scp',
  'sftp',
  'rsync',
  'curl',
  'wget',
  'rm',
  'rmdir',
  'mv',
  'dd',
  'mkfs',
  'chmod',
  'chown',
  'kill',
  'pkill',
  'killall',
  'find',
  'tar',
  'open',
  'osascript'
])

// Mutating or credential-sensitive subcommands stay exact-match only.
const RESTRICTED_SUBCOMMANDS = new Set([
  'delete',
  'destroy',
  'drop',
  'remove',
  'rm',
  'purge',
  'prune',
  'push',
  'merge',
  'reset',
  'rebase',
  'force',
  'publish',
  'deploy',
  'exec',
  'run',
  'eval',
  'shell',
  'login',
  'logout',
  'auth',
  'token',
  'secret',
  'apply',
  'install',
  'uninstall',
  'kill',
  'stop',
  'clean',
  'config',
  'set'
])

// Flags that can write files, override config, or execute helper programs stay exact-match only.
const RESTRICTED_PREFIX_FLAGS = new Set([
  '-c',
  '-e',
  '-o',
  '--config',
  '--exec',
  '--output',
  '--ext-diff',
  '--textconv',
  '--upload-pack',
  '--receive-pack'
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readConsistentBooleanField(
  rawInput: Record<string, unknown>,
  keys: readonly string[]
): boolean | null | undefined {
  let found: boolean | undefined
  for (const key of keys) {
    if (!(key in rawInput) || rawInput[key] === undefined) {
      continue
    }
    const value = rawInput[key]
    if (typeof value !== 'boolean') {
      return null
    }
    if (found !== undefined && found !== value) {
      return null
    }
    found = value
  }
  return found
}

/** Extracts a safe `[executable, subcommand, ...]` prefix for simple single commands, or null. */
export function safeExecuteCommandPrefix(command: string): readonly string[] | null {
  if (!command || SHELL_UNSAFE_CHARS.test(command)) {
    return null
  }
  const tokens = command.trim().split(/\s+/).filter(Boolean)
  if (tokens.length < 2) {
    return null
  }
  const executable = tokens[0]!
  const normalizedExec = executable.toLowerCase()
  if (!SAFE_EXECUTABLE_TOKEN.test(executable) || EXCLUDED_PREFIX_EXECUTABLES.has(normalizedExec)) {
    return null
  }
  const subcommands: string[] = []
  for (let index = 1; index < tokens.length && subcommands.length < 2; index += 1) {
    const token = tokens[index]!
    if (!SAFE_SUBCOMMAND_TOKEN.test(token)) {
      break
    }
    if (RESTRICTED_SUBCOMMANDS.has(token)) {
      return null
    }
    subcommands.push(token)
  }
  if (subcommands.length === 0) {
    return null
  }
  for (let index = 1 + subcommands.length; index < tokens.length; index += 1) {
    if (RESTRICTED_PREFIX_FLAGS.has(tokens[index]!.toLowerCase())) {
      return null
    }
  }
  return [normalizedExec, ...subcommands]
}

/** Fail-closed key for remembering an ACP permission approval within the current session. */
export function acpSessionAllowKey(
  request: RequestPermissionRequest,
  target?: { cwd?: string }
): string | null {
  // Reject any option carrying agy.security.warning metadata, even if its display text is blank.
  const hasSecurityWarning = request.options.some(
    (option) => isRecord(option._meta) && 'agy.security.warning' in option._meta
  )
  const hasAllowOnce = request.options.some((option) => option.kind === 'allow_once')
  const hasAllowAlways = request.options.some((option) => option.kind === 'allow_always')
  const hasCollidingId = request.options.some(
    (option) => option.optionId === ACP_SESSION_ALLOW_OPTION_ID
  )
  if (hasSecurityWarning || !hasAllowOnce || hasAllowAlways || hasCollidingId) {
    return null
  }
  const { toolCall } = request
  if (toolCall.kind === 'execute') {
    if (!isRecord(toolCall.rawInput)) {
      return null
    }
    const command = readConsistentStringField(toolCall.rawInput, COMMAND_INPUT_KEYS, true)
    const rawCwd = readConsistentStringField(toolCall.rawInput, CWD_INPUT_KEYS, false)
    const bypassSandbox = readConsistentBooleanField(toolCall.rawInput, BYPASS_SANDBOX_KEYS)
    const effectiveCwd = rawCwd && rawCwd.trim().length > 0 ? rawCwd : (target?.cwd?.trim() ?? '')
    if (!command || rawCwd === null || bypassSandbox === null || !effectiveCwd) {
      return null
    }
    const prefix = safeExecuteCommandPrefix(command)
    return prefix
      ? JSON.stringify(['execute-prefix', prefix, effectiveCwd, bypassSandbox ?? false])
      : JSON.stringify(['execute-exact', command, effectiveCwd, bypassSandbox ?? false])
  }
  const kind = toolCall.kind ?? ''
  const name = typeof toolCall.name === 'string' ? toolCall.name.trim() : ''
  const title = typeof toolCall.title === 'string' ? toolCall.title.trim() : ''
  if (!name && !title) {
    return null
  }
  let serverName = ''
  let toolName = ''
  if (isRecord(toolCall.rawInput)) {
    const parsedServer = readConsistentStringField(toolCall.rawInput, MCP_SERVER_KEYS, false)
    const parsedTool = readConsistentStringField(toolCall.rawInput, MCP_TOOL_KEYS, false)
    if (parsedServer === null || parsedTool === null) {
      return null
    }
    serverName = parsedServer ?? ''
    toolName = parsedTool ?? ''
  }
  if (serverName && toolName) {
    return JSON.stringify(['mcp', kind, serverName, toolName])
  }
  // Reject generic MCP wrapper calls that omit server/tool identity and carry no distinct title.
  if (name === 'call_mcp_tool' && (!title || title === name)) {
    return null
  }
  return JSON.stringify(['tool', kind, name, title, serverName, toolName])
}

/** Adds Orca's session-scoped approval option and maps it back to the agent's allow_once option. */
export function withAcpSessionAllowOption(
  presentation: AcpRequestPresentation,
  allowOnceOptionId: string
): AcpRequestPresentation {
  if (presentation.body.kind !== 'approval') {
    return presentation
  }
  const existing = presentation.body.options
  if (
    existing.some(
      (option) => option.id === ACP_SESSION_ALLOW_OPTION_ID || option.intent === 'allow_always'
    )
  ) {
    return presentation
  }
  const allowOnceIndex = existing.findIndex((option) => option.id === allowOnceOptionId)
  if (allowOnceIndex === -1) {
    return presentation
  }
  const sessionOption = {
    id: ACP_SESSION_ALLOW_OPTION_ID,
    label: ACP_SESSION_ALLOW_LABEL,
    intent: 'allow_always' as const,
    sessionOnly: true as const
  }
  const options = [
    ...existing.slice(0, allowOnceIndex + 1),
    sessionOption,
    ...existing.slice(allowOnceIndex + 1)
  ]
  return {
    ...presentation,
    body: { ...presentation.body, options },
    reply: (response) =>
      response !== null &&
      response.kind === 'option' &&
      response.optionId === ACP_SESSION_ALLOW_OPTION_ID
        ? presentation.reply({ kind: 'option', optionId: allowOnceOptionId })
        : presentation.reply(response)
  }
}
