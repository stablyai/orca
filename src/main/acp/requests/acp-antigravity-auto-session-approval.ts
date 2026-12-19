// Security boundary: session-scoped approval for Antigravity Approve-for-me (auto) default_fallback
// escalations uses exact tool/command identity without shell parsing and never overrides warnings.
import type { AcpRequestPresentation } from '../acp-dialects/acp-dialect'
import type { RequestPermissionRequest } from '../generated/acp-protocol.generated'
import {
  COMMAND_INPUT_KEYS,
  CWD_INPUT_KEYS,
  isAntigravityAutoReviewEscalation,
  readConsistentStringField
} from './acp-antigravity-worker-orchestration-approval'

export const ANTIGRAVITY_AUTO_SESSION_ALLOW_OPTION_ID = 'allowForSession'
const ANTIGRAVITY_AUTO_SESSION_ALLOW_LABEL = 'Allow for this session'

const MCP_SERVER_KEYS = ['ServerName', 'server_name', 'serverName'] as const
const MCP_TOOL_KEYS = ['ToolName', 'tool_name', 'toolName'] as const
const BYPASS_SANDBOX_KEYS = ['BypassSandbox', 'bypass_sandbox', 'bypassSandbox'] as const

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

/** Fail-closed key for remembering an Antigravity Auto default_fallback approval in this session. */
export function antigravityAutoSessionAllowKey(
  request: RequestPermissionRequest,
  target?: { cwd?: string }
): string | null {
  if (!isAntigravityAutoReviewEscalation(request)) {
    return null
  }
  // Reject any option carrying agy.security.warning metadata, even if its display text is blank.
  const hasSecurityWarning = request.options.some(
    (option) => isRecord(option._meta) && 'agy.security.warning' in option._meta
  )
  const hasAllowOnce = request.options.some((option) => option.kind === 'allow_once')
  const hasAllowAlways = request.options.some((option) => option.kind === 'allow_always')
  const hasCollidingId = request.options.some(
    (option) => option.optionId === ANTIGRAVITY_AUTO_SESSION_ALLOW_OPTION_ID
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
    return JSON.stringify(['execute', command, effectiveCwd, bypassSandbox ?? false])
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
  // Reject generic MCP wrapper calls that omit server/tool identity and carry no distinct title.
  if (name === 'call_mcp_tool' && (!serverName || !toolName) && (!title || title === name)) {
    return null
  }
  return JSON.stringify(['tool', kind, name, title, serverName, toolName])
}

/** Adds Orca's session-scoped approval option and maps it back to the agent's allow_once option. */
export function withAntigravityAutoSessionAllowOption(
  presentation: AcpRequestPresentation,
  allowOnceOptionId: string
): AcpRequestPresentation {
  if (presentation.body.kind !== 'approval') {
    return presentation
  }
  const existing = presentation.body.options
  if (
    existing.some(
      (option) =>
        option.id === ANTIGRAVITY_AUTO_SESSION_ALLOW_OPTION_ID || option.intent === 'allow_always'
    )
  ) {
    return presentation
  }
  const allowOnceIndex = existing.findIndex((option) => option.id === allowOnceOptionId)
  if (allowOnceIndex === -1) {
    return presentation
  }
  const sessionOption = {
    id: ANTIGRAVITY_AUTO_SESSION_ALLOW_OPTION_ID,
    label: ANTIGRAVITY_AUTO_SESSION_ALLOW_LABEL,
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
      response.optionId === ANTIGRAVITY_AUTO_SESSION_ALLOW_OPTION_ID
        ? presentation.reply({ kind: 'option', optionId: allowOnceOptionId })
        : presentation.reply(response)
  }
}
