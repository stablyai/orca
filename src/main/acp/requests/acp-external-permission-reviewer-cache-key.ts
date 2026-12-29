// Exact canonical session-approval cache key for external permission reviewer `forSession` decisions.
import type { RequestPermissionRequest } from '../generated/acp-protocol.generated'
import { isDegradedAcpPermissionRequest } from '../protocol/acp-permission-requests'
import * as workerApproval from './acp-antigravity-worker-orchestration-approval'
import {
  BYPASS_SANDBOX_KEYS,
  hasSecurityWarningMetadata,
  isRecord,
  readConsistentBooleanField,
  serializeExactInput
} from './acp-external-permission-reviewer-protocol'

const MCP_SERVER_KEYS = ['ServerName', 'server_name', 'serverName'] as const
const MCP_TOOL_KEYS = ['ToolName', 'tool_name', 'toolName'] as const

/** Exact cache key for reviewer-approved `forSession` decisions; binds full arguments and fails closed. */
export function externalPermissionReviewCacheKey(
  request: RequestPermissionRequest,
  cwd: string,
  scriptSha256?: string
): string | null {
  if (isDegradedAcpPermissionRequest(request) || hasSecurityWarningMetadata(request)) {
    return null
  }
  const { toolCall } = request
  if (toolCall.kind === 'execute') {
    if (!isRecord(toolCall.rawInput)) {
      return null
    }
    const serializedInput = serializeExactInput(toolCall.rawInput)
    const command = workerApproval.readConsistentStringField(
      toolCall.rawInput,
      workerApproval.COMMAND_INPUT_KEYS,
      true
    )
    const rawCwd = workerApproval.readConsistentStringField(
      toolCall.rawInput,
      workerApproval.CWD_INPUT_KEYS,
      false
    )
    const bypassSandbox = readConsistentBooleanField(toolCall.rawInput, BYPASS_SANDBOX_KEYS)
    const effectiveCwd = rawCwd && rawCwd.trim().length > 0 ? rawCwd : cwd.trim()
    if (
      serializedInput === null ||
      !command ||
      rawCwd === null ||
      bypassSandbox === null ||
      !effectiveCwd
    ) {
      return null
    }
    return JSON.stringify([
      'execute',
      command,
      effectiveCwd,
      bypassSandbox ?? false,
      serializedInput,
      ...(scriptSha256 ? [scriptSha256] : [])
    ])
  }
  const kind = toolCall.kind ?? ''
  const name = typeof toolCall.name === 'string' ? toolCall.name.trim() : ''
  const title = typeof toolCall.title === 'string' ? toolCall.title.trim() : ''
  if (!name && !title) {
    return null
  }
  const serializedInput = serializeExactInput(toolCall.rawInput)
  if (serializedInput === null) {
    return null
  }
  let serverName = ''
  let toolName = ''
  if (isRecord(toolCall.rawInput)) {
    const parsedServer = workerApproval.readConsistentStringField(
      toolCall.rawInput,
      MCP_SERVER_KEYS,
      false
    )
    const parsedTool = workerApproval.readConsistentStringField(
      toolCall.rawInput,
      MCP_TOOL_KEYS,
      false
    )
    if (parsedServer === null || parsedTool === null) {
      return null
    }
    serverName = parsedServer ?? ''
    toolName = parsedTool ?? ''
  }
  if (serverName && toolName) {
    return JSON.stringify(['mcp', kind, serverName, toolName, serializedInput])
  }
  if (name === 'call_mcp_tool') {
    return null
  }
  return JSON.stringify(['tool', kind, name, title, serverName, toolName, serializedInput])
}
