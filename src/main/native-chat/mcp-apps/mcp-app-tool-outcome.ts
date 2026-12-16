import {
  readMcpAppToolResult,
  type McpAppToolResult
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'

export class McpAppToolOutcomeUnknown extends Error {
  constructor(cause?: unknown) {
    super('The tool may already have run. Check the result before trying again.', { cause })
  }
}

// Another phone page may acknowledge its marker while the original request is still executing.
const mobileCalls = new Set<string>()

export function claimMobileMcpAppCall(sessionId: string, itemId: string, viewId?: string) {
  const key = JSON.stringify([sessionId, itemId, viewId])
  if (mobileCalls.has(key)) {
    throw new Error('A tool call from this view is still running.')
  }
  mobileCalls.add(key)
  return {
    [Symbol.dispose]() {
      mobileCalls.delete(key)
    }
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
