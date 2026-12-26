// Security boundary: auto-approve Antigravity Approve-for-me (auto) escalations only for Orca's
// session-scoped loopback orchestration MCP server with role- and dispatch-bound arguments.
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  ALLOWED_BOT_SEND_TYPES,
  ANTIGRAVITY_BOT_MCP_TOOLS,
  ANTIGRAVITY_WORKER_MCP_TOOLS,
  FORBIDDEN_BOT_REPLY_KEYS,
  FORBIDDEN_BOT_SEND_KEYS,
  isValidBotSendRecipient,
  type AntigravityActiveWorkerDispatch,
  type AntigravityOrchestrationMcpRole
} from '../../runtime/orchestration/mcp-relay/antigravity-orchestration-mcp-contract'
import type { RequestPermissionRequest } from '../generated/acp-protocol.generated'
import { isAntigravityAutoReviewEscalation } from './acp-antigravity-worker-orchestration-approval'

function readMcpArguments(raw: Record<string, unknown>): Record<string, unknown> | null {
  if (raw.Arguments === undefined) {
    return {}
  }
  return isPlainRecord(raw.Arguments) ? raw.Arguments : null
}

function stableEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keysA = Object.keys(a).sort()
  const keysB = Object.keys(b).sort()
  if (keysA.length !== keysB.length) {
    return false
  }
  return keysA.every(
    (key, i) => key === keysB[i] && JSON.stringify(a[key]) === JSON.stringify(b[key])
  )
}

function hasForbiddenKey(args: Record<string, unknown>, forbidden: readonly string[]): boolean {
  return forbidden.some((key) => key in args && args[key] !== undefined)
}

function isAllowedWorkerTool(
  toolName: string,
  args: Record<string, unknown>,
  activeDispatch: AntigravityActiveWorkerDispatch | null
): boolean {
  if (!activeDispatch || !ANTIGRAVITY_WORKER_MCP_TOOLS.has(toolName)) {
    return false
  }
  const requiresDispatch =
    toolName === 'orca_worker_done' ||
    toolName === 'orca_worker_escalate' ||
    toolName === 'orca_worker_brief' ||
    toolName === 'orca_worker_ask' ||
    toolName === 'orca_worker_progress'
  if (requiresDispatch && args.dispatchId !== activeDispatch.dispatchId) {
    return false
  }
  if (
    (toolName === 'orca_worker_done' || toolName === 'orca_worker_escalate') &&
    args.taskId !== activeDispatch.taskId
  ) {
    return false
  }
  if (args.dispatchId !== undefined && args.dispatchId !== activeDispatch.dispatchId) {
    return false
  }
  return true
}

function isAllowedBotTool(toolName: string, args: Record<string, unknown>): boolean {
  if (!ANTIGRAVITY_BOT_MCP_TOOLS.has(toolName)) {
    return false
  }
  if (toolName === 'orca_bot_send_message') {
    if (hasForbiddenKey(args, FORBIDDEN_BOT_SEND_KEYS)) {
      return false
    }
    if (typeof args.to !== 'string' || !isValidBotSendRecipient(args.to)) {
      return false
    }
    if (
      args.type !== undefined &&
      (typeof args.type !== 'string' || !ALLOWED_BOT_SEND_TYPES.has(args.type))
    ) {
      return false
    }
    return true
  }
  if (toolName === 'orca_bot_reply_message') {
    if (hasForbiddenKey(args, FORBIDDEN_BOT_REPLY_KEYS)) {
      return false
    }
    return (
      typeof args.id === 'string' &&
      args.id.trim().length > 0 &&
      typeof args.body === 'string' &&
      args.body.trim().length > 0
    )
  }
  return true
}

/** True only when an Antigravity execute permission request invokes an allowed Orca orchestration MCP tool. */
export function isAllowedAntigravityOrchestrationMcpRequest(
  request: RequestPermissionRequest,
  target: {
    serverName: string
    role: AntigravityOrchestrationMcpRole
    activeDispatch: AntigravityActiveWorkerDispatch | null
  }
): boolean {
  if (request.toolCall.kind !== 'execute' || !isAntigravityAutoReviewEscalation(request)) {
    return false
  }
  const rawInput = request.toolCall.rawInput
  if (!isPlainRecord(rawInput)) {
    return false
  }
  const serverName = rawInput.ServerName
  const toolName = rawInput.ToolName
  if (serverName !== target.serverName || typeof toolName !== 'string') {
    return false
  }
  const args = readMcpArguments(rawInput)
  if (!args) {
    return false
  }
  // Fail closed when agy also populates toolCall.args with conflicting metadata.
  if ('args' in request.toolCall && request.toolCall.args !== undefined) {
    const mirror = request.toolCall.args
    if (
      !isPlainRecord(mirror) ||
      mirror.ServerName !== serverName ||
      mirror.ToolName !== toolName
    ) {
      return false
    }
    const mirrorArgs = readMcpArguments(mirror)
    if (!mirrorArgs || !stableEqual(args, mirrorArgs)) {
      return false
    }
  }
  return target.role === 'worker'
    ? isAllowedWorkerTool(toolName, args, target.activeDispatch)
    : isAllowedBotTool(toolName, args)
}
