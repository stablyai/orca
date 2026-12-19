// Security boundary: Orca-managed session-scoped approvals for ACP permission prompts.
// Prefix grants apply only to single shell-metacharacter-free commands with non-destructive
// subcommands bound to (cwd, bypassSandbox); everything else falls back to exact matching.
import type { AcpRequestPresentation } from '../acp-dialects/acp-dialect'
import type { RequestPermissionRequest } from '../generated/acp-protocol.generated'
import {
  COMMAND_INPUT_KEYS,
  CWD_INPUT_KEYS,
  isAntigravityAutoReviewEscalation,
  readConsistentStringField
} from './acp-antigravity-worker-orchestration-approval'

export const ACP_SESSION_ALLOW_OPTION_ID = 'allowForSession'
const ACP_SESSION_ALLOW_LABEL = 'Allow for this session'

const MCP_SERVER_KEYS = ['ServerName', 'server_name', 'serverName'] as const
const MCP_TOOL_KEYS = ['ToolName', 'tool_name', 'toolName'] as const
const BYPASS_SANDBOX_KEYS = ['BypassSandbox', 'bypass_sandbox', 'bypassSandbox'] as const

const SHELL_UNSAFE_CHARS = /[\0\r\n;|&<>`$(){}*?!%^~\\'"=@[\]]/
const SAFE_EXECUTABLE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const SAFE_SUBCOMMAND_TOKEN = /^[a-z][a-z0-9-]*$/

// Explicit allowlist of non-destructive (executable, subcommand...) prefixes eligible for session
// prefix grants. Interpreters, shells, dual-purpose commands (e.g. git branch), and unknown tools
// are excluded by default and fall back to exact command matching.
const ALLOWED_PREFIX_SUBCOMMANDS: ReadonlyMap<string, readonly (readonly string[])[]> = new Map([
  [
    'git',
    'status diff log show rev-parse rev-list ls-files ls-tree blame grep describe merge-base shortlog check-ignore'
      .split(' ')
      .map((sub) => [sub])
  ],
  [
    'gh',
    [
      'pr view',
      'pr list',
      'pr checks',
      'pr diff',
      'pr status',
      'issue view',
      'issue list',
      'issue status',
      'run view',
      'run list',
      'release view',
      'release list',
      'repo view',
      'repo list',
      'workflow list',
      'workflow view',
      'search issues',
      'search prs',
      'search code',
      'search repos',
      'search commits'
    ].map((entry) => entry.split(' '))
  ],
  ['go', 'test vet list doc version'.split(' ').map((sub) => [sub])]
])

// Canonical flag names (leading dashes and Go's `test.` prefix stripped) that can write files,
// override config/cwd, mutate state, or execute helper programs stay exact-match only.
const RESTRICTED_PREFIX_FLAG_NAMES = new Set(
  'c d e f o u w x exec toolexec vettool overlay cpuprofile memprofile coverprofile blockprofile mutexprofile trace outputdir config dir prefix eval output output-file outputfile ext-diff textconv no-index open-files-in-pager upload-pack receive-pack script-shell userconfig globalconfig manifest-path target-dir fix write update delete force method web'.split(
    ' '
  )
)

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

function hasNonPosixSpaceOrControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if ((code < 0x20 && code !== 0x09) || code === 0x7f || code === 0xfeff) {
      return true
    }
    if (code > 0x7f && /\s/.test(value[index]!)) {
      return true
    }
  }
  return false
}

// Fail closed on non-default_fallback Antigravity auto-review escalations (e.g. policy/hook/ask).
function hasBlockedAutoReviewEscalation(request: RequestPermissionRequest): boolean {
  const meta = request._meta
  if (!isRecord(meta) || !isRecord(meta.antigravity) || meta.antigravity.autoReview === undefined) {
    return false
  }
  return !isAntigravityAutoReviewEscalation(request)
}

/** Extracts a safe `[executable, subcommand, ...]` prefix for simple single commands, or null. */
export function safeExecuteCommandPrefix(command: string): readonly string[] | null {
  if (!command || SHELL_UNSAFE_CHARS.test(command) || hasNonPosixSpaceOrControl(command)) {
    return null
  }
  const tokens = command
    .trim()
    .split(/[ \t]+/)
    .filter(Boolean)
  if (tokens.length < 2) {
    return null
  }
  const executable = tokens[0]!
  const normalizedExec = executable.toLowerCase()
  const baseExec = normalizedExec.replace(/\.exe$/, '')
  const allowedSubcommands = SAFE_EXECUTABLE_TOKEN.test(executable)
    ? ALLOWED_PREFIX_SUBCOMMANDS.get(baseExec)
    : undefined
  if (!allowedSubcommands) {
    return null
  }
  const matched = allowedSubcommands.find(
    (prefix) =>
      tokens.length >= 1 + prefix.length &&
      prefix.every(
        (sub, idx) => SAFE_SUBCOMMAND_TOKEN.test(tokens[1 + idx]!) && tokens[1 + idx] === sub
      )
  )
  if (!matched) {
    return null
  }
  for (let index = 1 + matched.length; index < tokens.length; index += 1) {
    const token = tokens[index]!
    const lower = token.toLowerCase()
    const flagName = lower.split('=', 1)[0]!
    const canonicalFlag = flagName.replace(/^-+/, '').replace(/^test\./, '')
    if (
      (token.startsWith('-') && RESTRICTED_PREFIX_FLAG_NAMES.has(canonicalFlag)) ||
      /^-[oO]/.test(token) ||
      (baseExec !== 'go' && /^-[^-].+/.test(token))
    ) {
      return null
    }
  }
  // Keep the executable's typed case so case-sensitive POSIX systems never alias `GIT` with `git`.
  return [executable, ...matched]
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
  if (
    hasSecurityWarning ||
    hasBlockedAutoReviewEscalation(request) ||
    !hasAllowOnce ||
    hasAllowAlways ||
    hasCollidingId
  ) {
    return null
  }
  const reviewGround = isAntigravityAutoReviewEscalation(request) ? 'auto-fallback' : 'standard'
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
      ? JSON.stringify([
          'execute-prefix',
          reviewGround,
          prefix,
          effectiveCwd,
          bypassSandbox ?? false
        ])
      : JSON.stringify([
          'execute-exact',
          reviewGround,
          command,
          effectiveCwd,
          bypassSandbox ?? false
        ])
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
    return JSON.stringify(['mcp', reviewGround, kind, serverName, toolName])
  }
  // Fail closed when the generic MCP wrapper omits server/tool identity or the tool has no name.
  if (name === 'call_mcp_tool' || !name) {
    return null
  }
  return JSON.stringify(['tool', reviewGround, kind, name, title, serverName, toolName])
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
