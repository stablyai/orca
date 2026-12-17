import { mcpAppCallRecord, type PendingCall } from './mcp-app-call-record'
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

const MAX_TRACKED_CALLS = 4096
const running = new Set<string>()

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

function requireSettled(key: string) {
  if (running.has(key)) {
    throw new Error('A tool call from this view is still running.')
  }
}

function unknown(call: PendingCall, cause?: unknown) {
  return new McpAppToolOutcomeUnknown(cause, call.receipt, call.tool, call.attemptId)
}

export async function acknowledgeMcpAppCall(key: string, receipt: string) {
  requireSettled(key)
  const record = mcpAppCallRecord(key)
  const call = await record.read()
  if (call) {
    if (call.receipt !== receipt) {
      throw unknown(call)
    }
    await record.release(call)
  }
}

export async function checkMcpAppCall(key: string) {
  requireSettled(key)
  const call = await mcpAppCallRecord(key).read()
  if (call) {
    throw unknown(call)
  }
}

export async function runMcpAppCall(
  key: string,
  tool: string,
  invoke: () => Promise<McpAppToolResult>,
  acknowledgesDelivery = true,
  attemptId?: string
): Promise<{ result: McpAppToolResult; receipt?: string }> {
  requireSettled(key)
  const record = mcpAppCallRecord(key)
  running.add(key)
  try {
    const prior = await record.read()
    if (prior) {
      throw unknown(prior)
    }
    const call = { receipt: randomUUID(), tool, attemptId }
    await record.hold(call)
    let result: McpAppToolResult
    try {
      result = await invoke()
    } catch (error) {
      if (error instanceof McpAppToolOutcomeUnknown) {
        throw unknown(call, error)
      }
      await record.release(call)
      throw error
    }
    if (!acknowledgesDelivery) {
      await record.release(call).catch((error: unknown) => {
        throw unknown(call, error)
      })
      return { result }
    }
    return { result, receipt: call.receipt }
  } finally {
    running.delete(key)
  }
}

// Only wrap the invocation. Discovery and permission failures precede any side effect.
export async function invokeMcpAppTool(invoke: () => Promise<unknown>): Promise<McpAppToolResult> {
  let reply: unknown
  try {
    reply = await invoke()
  } catch (error) {
    throw new McpAppToolOutcomeUnknown(error)
  }
  const result = readMcpAppToolResult(reply)
  if (!result) {
    throw new McpAppToolOutcomeUnknown()
  }
  return result
}
