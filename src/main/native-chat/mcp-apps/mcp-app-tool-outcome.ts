import type { HeldMcpAppChats } from './mcp-app-call-directories'
import { tryLockMcpAppChats, tryLockUnassignedMcpAppCall } from './mcp-app-admission'
import type { PreparedMcpAppTool } from '../agent-session-wire/providers/structured-agent-session-adapter'
import {
  McpAppReceiptRollbackFailed,
  mcpAppCallRecord,
  recoverChatCalls,
  type ChatCallRequest,
  type McpAppCallKey,
  type PendingCall
} from './mcp-app-call-record'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { randomUUID } from 'node:crypto'
import {
  readMcpAppToolResult,
  type McpAppToolResult
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'

// Even if storage rejects cleanup, distinguish a failed pre-dispatch check on this host.
const undispatched = new BoundedMap<string, true>({ maxEntries: 4096 })
const cleanupFailed =
  'Tool not dispatched. Its receipt could not be removed. Check host storage and clear the receipt before retrying.'

export class McpAppToolOutcomeUnknown extends Error {
  constructor(
    cause?: unknown,
    readonly receipt?: string,
    readonly previousTool?: string,
    readonly attemptId?: string,
    readonly notDispatched = !!receipt && undispatched.get(receipt) === true
  ) {
    super(
      notDispatched
        ? cleanupFailed
        : 'The tool may already have run. Check the result before trying again.',
      { cause }
    )
  }
}

const running = new Set<string>()
const activeReceipts = new Set<string>()

export async function recoverMcpAppCalls(
  sessionId: string,
  request: ChatCallRequest,
  check: () => void,
  heldChats?: HeldMcpAppChats
) {
  check()
  if ('inspectChatOutcomes' in request) {
    return recoverChatCalls(sessionId, request, activeReceipts, check, heldChats)
  }
  using lock = request.unassigned ? tryLockUnassignedMcpAppCall() : tryLockMcpAppChats([sessionId])
  if (!lock) {
    throw new Error('A tool call is still running. Check again when it finishes.')
  }
  return await recoverChatCalls(sessionId, request, activeReceipts, check, heldChats)
}

function requireSettled(key: McpAppCallKey) {
  if (running.has(key.view)) {
    throw new Error('A tool call from this view is still running.')
  }
}

function unknown(call: PendingCall, cause?: unknown) {
  return new McpAppToolOutcomeUnknown(cause, call.receipt, call.tool, call.attemptId)
}

export async function acknowledgeMcpAppCall(
  key: McpAppCallKey,
  receipt: string,
  check?: () => void
) {
  requireSettled(key)
  const record = mcpAppCallRecord(key)
  const call = await record.read()
  if (call) {
    if (call.receipt !== receipt) {
      throw unknown(call)
    }
    await record.release(call, check)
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
  const receipt = randomUUID()
  running.add(key.view)
  activeReceipts.add(receipt)
  try {
    const prior = await record.read()
    if (prior) {
      throw unknown(prior)
    }
    const prepared = await prepare()
    check()
    prepared.check()
    const call = { receipt, tool, attemptId, startedAt: Date.now() }
    await record.hold(call).catch((cause: unknown) => {
      if (cause instanceof McpAppReceiptRollbackFailed) {
        undispatched.set(receipt, true)
        throw unknown(call, cause)
      }
      throw cause
    })
    try {
      check()
      prepared.check()
    } catch (error) {
      await record.release(call).catch((cause: unknown) => {
        undispatched.set(call.receipt, true)
        throw unknown(call, cause)
      })
      throw error
    }
    const result = await invokeMcpAppTool(prepared.invoke).catch((error: unknown) => {
      throw unknown(call, error)
    })
    if (!acknowledgesDelivery) {
      await record.release(call).catch(() => {
        console.warn('[mcp-apps] Tool returned a result but its receipt could not be cleared.')
      })
      return { result }
    }
    return { result, receipt: call.receipt }
  } finally {
    activeReceipts.delete(receipt)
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
