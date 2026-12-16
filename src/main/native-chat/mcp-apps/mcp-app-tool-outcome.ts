import { randomUUID } from 'node:crypto'
import {
  readMcpAppToolResult,
  type McpAppToolResult
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'

export class McpAppToolOutcomeUnknown extends Error {
  constructor(
    cause?: unknown,
    readonly receipt?: string
  ) {
    super('The tool may already have run. Check the result before trying again.', { cause })
  }
}

// A mobile result remains unconfirmed until the client receives it or someone checks the outcome.
const RECEIPT_LIFETIME_MS = 24 * 60 * 60 * 1000
const MAX_MOBILE_CALLS = 4096
const mobileCalls = new Map<string, 'running' | { receipt: string; expires: number }>()
const desktopCalls = new Map<string, number>()

export function acknowledgeMcpAppCall(key: string, receipt: string) {
  const call = mobileCalls.get(key)
  if (call && call !== 'running' && call.receipt === receipt) {
    mobileCalls.delete(key)
  }
}

export async function runMcpAppCall(
  key: string,
  mobile: boolean,
  invoke: () => Promise<McpAppToolResult>
): Promise<{ result: McpAppToolResult; receipt?: string }> {
  const now = Date.now()
  const pending = mobileCalls.get(key)
  if (pending && pending !== 'running') {
    if (pending.expires > now) {
      throw new McpAppToolOutcomeUnknown(undefined, pending.receipt)
    }
    mobileCalls.delete(key)
  }
  if (pending === 'running' || (mobile && desktopCalls.has(key))) {
    throw new Error('A tool call from this view is still running.')
  }
  if (!mobile) {
    desktopCalls.set(key, (desktopCalls.get(key) ?? 0) + 1)
    try {
      return { result: await invoke() }
    } finally {
      const remaining = (desktopCalls.get(key) ?? 1) - 1
      if (remaining) {
        desktopCalls.set(key, remaining)
      } else {
        desktopCalls.delete(key)
      }
    }
  }
  if (mobileCalls.size >= MAX_MOBILE_CALLS) {
    for (const [id, call] of mobileCalls) {
      if (call !== 'running' && call.expires <= now) {
        mobileCalls.delete(id)
      }
    }
  }
  if (mobileCalls.size >= MAX_MOBILE_CALLS) {
    throw new Error('Too many unconfirmed mobile tool calls. Check their results first.')
  }
  const receipt = randomUUID()
  mobileCalls.set(key, 'running')
  try {
    const result = await invoke()
    mobileCalls.set(key, { receipt, expires: Date.now() + RECEIPT_LIFETIME_MS })
    return { result, receipt }
  } catch (error) {
    if (error instanceof McpAppToolOutcomeUnknown) {
      mobileCalls.set(key, { receipt, expires: Date.now() + RECEIPT_LIFETIME_MS })
      throw new McpAppToolOutcomeUnknown(error, receipt)
    }
    mobileCalls.delete(key)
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
