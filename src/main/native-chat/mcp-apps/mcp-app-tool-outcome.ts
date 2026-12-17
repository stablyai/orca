import { randomUUID } from 'node:crypto'
import {
  readMcpAppToolResult,
  type McpAppToolResult
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'

export class McpAppToolOutcomeUnknown extends Error {
  constructor(
    cause?: unknown,
    readonly receipt?: string,
    readonly previousTool?: string,
    readonly attemptId?: string
  ) {
    super('The tool may already have run. Check the result before trying again.', { cause })
  }
}

// Keep the view locked through RPC delivery and dispatch to the requesting document.
const RECEIPT_LIFETIME_MS = 24 * 60 * 60 * 1000
const MAX_TRACKED_CALLS = 4096
const calls = new Map<
  string,
  'running' | { receipt: string; tool: string; attemptId?: string; expires: number }
>()

// Legacy callers may omit the row generation. Hold the logical view before resolving that alias.
const validating = new Set<string>()

export function checkMcpAppAdmission(view: string) {
  if (validating.has(view)) {
    throw new Error('A tool call from this view is still running.')
  }
}

export function reserveMcpAppAdmission(view: string) {
  checkMcpAppAdmission(view)
  if (validating.size >= MAX_TRACKED_CALLS) {
    throw new Error('Too many pending tool calls.')
  }
  validating.add(view)
  return {
    [Symbol.dispose]() {
      validating.delete(view)
    }
  }
}

export function acknowledgeMcpAppCall(key: string, receipt: string) {
  const call = calls.get(key)
  if (call && call !== 'running' && call.receipt === receipt) {
    calls.delete(key)
  }
  // A retry is safe only when no other receipt or call remains.
  checkMcpAppCall(key)
}

export function checkMcpAppCall(key: string) {
  const now = Date.now()
  const pending = calls.get(key)
  if (pending && pending !== 'running') {
    if (pending.expires > now) {
      throw new McpAppToolOutcomeUnknown(
        undefined,
        pending.receipt,
        pending.tool,
        pending.attemptId
      )
    }
    calls.delete(key)
  }
  if (pending === 'running') {
    throw new Error('A tool call from this view is still running.')
  }
}
export async function runMcpAppCall(
  key: string,
  tool: string,
  invoke: () => Promise<McpAppToolResult>,
  acknowledgesDelivery = true,
  attemptId?: string
): Promise<{ result: McpAppToolResult; receipt?: string }> {
  checkMcpAppCall(key)
  const now = Date.now()
  if (calls.size >= MAX_TRACKED_CALLS) {
    for (const [id, call] of calls) {
      if (call !== 'running' && call.expires <= now) {
        calls.delete(id)
      }
    }
  }
  if (calls.size >= MAX_TRACKED_CALLS) {
    throw new Error('Too many unconfirmed tool calls. Check their results first.')
  }
  const receipt = randomUUID()
  calls.set(key, 'running')
  try {
    const result = await invoke()
    if (!acknowledgesDelivery) {
      calls.delete(key)
      return { result }
    }
    calls.set(key, { receipt, tool, attemptId, expires: Date.now() + RECEIPT_LIFETIME_MS })
    return { result, receipt }
  } catch (error) {
    if (error instanceof McpAppToolOutcomeUnknown) {
      calls.set(key, { receipt, tool, attemptId, expires: Date.now() + RECEIPT_LIFETIME_MS })
      throw new McpAppToolOutcomeUnknown(error, receipt, tool, attemptId)
    }
    calls.delete(key)
    throw error
  }
}

// Only wrap the invocation. Discovery and permission failures precede any side effect.
export async function invokeMcpAppTool(
  invoke: () => Promise<unknown>,
  unanswered: (error: unknown) => boolean
): Promise<McpAppToolResult> {
  let reply: unknown
  try {
    reply = await invoke()
  } catch (error) {
    if (!unanswered(error)) {
      throw error
    }
    throw new McpAppToolOutcomeUnknown(error)
  }
  const result = readMcpAppToolResult(reply)
  if (!result) {
    throw new McpAppToolOutcomeUnknown()
  }
  return result
}
