// Security boundary: Orca-managed session-scoped approvals for ACP permission prompts.
// Capability-tiered prefix grants apply only to single commands classified by
// safeExecuteCommandScope bound to (cwd, bypassSandbox); everything else stays exact-match.
import type { AcpRequestPresentation } from '../acp-dialects/acp-dialect'
import type { RequestPermissionRequest } from '../generated/acp-protocol.generated'
import {
  COMMAND_INPUT_KEYS,
  CWD_INPUT_KEYS,
  isAntigravityAutoReviewEscalation,
  readConsistentStringField
} from './acp-antigravity-worker-orchestration-approval'
import { safeExecuteCommandPrefix, safeExecuteCommandScope } from './acp-session-command-scope'

export { safeExecuteCommandPrefix }

export const ACP_SESSION_ALLOW_OPTION_ID = 'allowForSession'
const ACP_SESSION_ALLOW_LABEL = 'Allow for this session'

const MCP_SERVER_KEYS = ['ServerName', 'server_name', 'serverName'] as const
const MCP_TOOL_KEYS = ['ToolName', 'tool_name', 'toolName'] as const
const BYPASS_SANDBOX_KEYS = ['BypassSandbox', 'bypass_sandbox', 'bypassSandbox'] as const

export type AcpSessionAllowScope = {
  readonly matchKey: string
  readonly grantKeys: readonly string[]
}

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

// Fail closed on non-default_fallback Antigravity auto-review escalations (e.g. policy/hook/ask).
function hasBlockedAutoReviewEscalation(request: RequestPermissionRequest): boolean {
  const meta = request._meta
  if (!isRecord(meta) || !isRecord(meta.antigravity) || meta.antigravity.autoReview === undefined) {
    return false
  }
  return !isAntigravityAutoReviewEscalation(request)
}

function readMcpIdentity(
  rawInput: unknown
): { readonly serverName: string; readonly toolName: string } | null | undefined {
  if (!isRecord(rawInput)) {
    return undefined
  }
  if (COMMAND_INPUT_KEYS.some((key) => key in rawInput && rawInput[key] !== undefined)) {
    return undefined
  }
  const serverName = readConsistentStringField(rawInput, MCP_SERVER_KEYS, false)
  const toolName = readConsistentStringField(rawInput, MCP_TOOL_KEYS, false)
  if (serverName === null || toolName === null) {
    return null
  }
  if (serverName?.trim() && toolName?.trim()) {
    return { serverName, toolName }
  }
  return undefined
}

/** Fail-closed match and grant scopes for remembering an ACP approval within the current session. */
export function acpSessionAllowScope(
  request: RequestPermissionRequest,
  target?: { cwd?: string },
  platform: NodeJS.Platform = process.platform
): AcpSessionAllowScope | null {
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
  const mcpIdentity = readMcpIdentity(toolCall.rawInput)
  if (mcpIdentity === null) {
    return null
  }
  if (mcpIdentity) {
    const key = JSON.stringify([
      'mcp',
      reviewGround,
      toolCall.kind ?? '',
      mcpIdentity.serverName,
      mcpIdentity.toolName
    ])
    return { matchKey: key, grantKeys: [key] }
  }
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
    const bypass = bypassSandbox ?? false
    const bypassLevels = bypass ? [true, false] : [false]
    const scope = safeExecuteCommandScope(command, platform)
    if (scope) {
      const makeKey = (group: readonly string[], level: boolean): string =>
        JSON.stringify(['execute-prefix', reviewGround, group, effectiveCwd, level])
      const matchKey = makeKey(scope.group, bypass)
      const grantKeys = [scope.group, ...scope.implied].flatMap((group) =>
        bypassLevels.map((level) => makeKey(group, level))
      )
      return { matchKey, grantKeys }
    }
    const makeExact = (level: boolean): string =>
      JSON.stringify(['execute-exact', reviewGround, command, effectiveCwd, level])
    return { matchKey: makeExact(bypass), grantKeys: bypassLevels.map(makeExact) }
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
    const key = JSON.stringify(['mcp', reviewGround, kind, serverName, toolName])
    return { matchKey: key, grantKeys: [key] }
  }
  // Fail closed when the generic MCP wrapper omits server/tool identity or the tool has no name.
  if (name === 'call_mcp_tool' || !name) {
    return null
  }
  const key = JSON.stringify(['tool', reviewGround, kind, name, title, serverName, toolName])
  return { matchKey: key, grantKeys: [key] }
}

/** Fail-closed key for remembering an ACP permission approval within the current session. */
export function acpSessionAllowKey(
  request: RequestPermissionRequest,
  target?: { cwd?: string }
): string | null {
  return acpSessionAllowScope(request, target)?.matchKey ?? null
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
