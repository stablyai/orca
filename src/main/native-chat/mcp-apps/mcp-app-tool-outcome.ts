import type { PreparedMcpAppTool } from '../agent-session-wire/providers/structured-agent-session-adapter'
import { mcpAppCallRecord, type McpAppCallKey, type PendingCall } from './mcp-app-call-record'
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

function requireSettled(key: McpAppCallKey) {
  if (running.has(key.view)) {
    throw new Error('A tool call from this view is still running.')
  }
}

function unknown(call: PendingCall, cause?: unknown) {
  return new McpAppToolOutcomeUnknown(cause, call.receipt, call.tool, call.attemptId)
}

export async function acknowledgeMcpAppCall(key: McpAppCallKey, receipt: string) {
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

export async function checkMcpAppCall(key: McpAppCallKey) {
  requireSettled(key)
  const call = await mcpAppCallRecord(key).read()
  if (call) {
    throw unknown(call)
  }
}

export async function runMcpAppCall(
  key: McpAppCallKey,
  tool: string,
  prepare: () => Promise<PreparedMcpAppTool>,
  check: () => void,
  acknowledgesDelivery = true,
  attemptId?: string
): Promise<{ result: McpAppToolResult; receipt?: string }> {
  requireSettled(key)
  const record = mcpAppCallRecord(key)
  running.add(key.view)
  try {
    const prior = await record.read()
    if (prior) {
      throw unknown(prior)
    }
    const prepared = await prepare()
    check()
    prepared.check()
    const call = { receipt: randomUUID(), tool, attemptId }
    await record.hold(call)
    try {
      check()
      prepared.check()
    } catch (error) {
      await record.release(call).catch(() => {})
      throw error
    }
    const result = await invokeMcpAppTool(prepared.invoke).catch((error: unknown) => {
      throw unknown(call, error)
    })
    if (!acknowledgesDelivery) {
      await record.release(call).catch((error: unknown) => {
        throw unknown(call, error)
      })
      return { result }
    }
    return { result, receipt: call.receipt }
  } finally {
    running.delete(key.view)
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
