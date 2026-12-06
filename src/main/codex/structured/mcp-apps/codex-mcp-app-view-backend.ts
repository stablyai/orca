// A running Codex session as an MCP App view's way to its server.

import { readMcpAppToolUi } from '../../../../shared/mcp-apps/mcp-app-tool-ui'
import { readMcpAppToolResult } from '../../../../shared/mcp-apps/mcp-app-view-record'
import {
  McpAppViewBackendError,
  type McpAppViewBackend,
  type McpAppViewBackendTool
} from '../../../native-chat/mcp-app-views/mcp-app-view-backend'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'

const READ_TIMEOUT_MS = 30_000
/** A tool may run long; Codex decides the call itself and asks nobody. */
const CALL_TIMEOUT_MS = 10 * 60_000

function tools(reply: unknown, server: string): McpAppViewBackendTool[] {
  const data = readRecord(reply).data
  const entry = (Array.isArray(data) ? data : []).map(readRecord).find((row) => row.name === server)
  return Object.entries(readRecord(entry?.tools)).map(([name, value]) => {
    const tool = readRecord(value)
    const title = readString(tool, 'title')
    const description = readString(tool, 'description')
    return {
      name,
      ui: readMcpAppToolUi(tool._meta),
      definition: {
        name,
        ...(title ? { title } : {}),
        ...(description ? { description } : {}),
        ...(tool.inputSchema === undefined ? {} : { inputSchema: tool.inputSchema })
      }
    }
  })
}

/** Null when the session is not running. */
export function codexMcpAppViewBackend(
  session: CodexSession | undefined
): McpAppViewBackend | null {
  if (!session || session.ended || session.connection.closed) {
    return null
  }
  const { threadId } = session
  const request = async (
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number
  ): Promise<unknown> => {
    if (session.ended || session.connection.closed) {
      throw new McpAppViewBackendError('not_running')
    }
    try {
      return await session.connection.request(method, params, { timeoutMs })
    } catch (error) {
      throw new McpAppViewBackendError(
        'failed',
        error instanceof Error ? error.message : String(error)
      )
    }
  }
  const read = async (server: string, uri: string, originCallId?: string): Promise<unknown> =>
    readRecord(
      await request(
        'mcpServer/resource/read',
        { threadId, server, uri, ...(originCallId ? { originCallId } : {}) },
        READ_TIMEOUT_MS
      )
    ).contents
  return {
    canCallTools: true,
    canReadResources: true,
    readView: read,
    readResource: (server, uri) => read(server, uri),
    listTools: async (server) =>
      tools(
        await request('mcpServerStatus/list', { threadId, serverName: server }, READ_TIMEOUT_MS),
        server
      ),
    callTool: async (server, tool, args, { modelCanCall }) => {
      // Codex runs `mcpServer/tool/call` without the approval its model's call to the same tool
      // would ask for, so a view may use only the tools no model can call.
      if (modelCanCall) {
        throw new McpAppViewBackendError(
          'refused',
          'In a Codex chat a view may only use the tools its server keeps for views.'
        )
      }
      return (
        readMcpAppToolResult(
          await request(
            'mcpServer/tool/call',
            { threadId, server, tool, arguments: args ?? {} },
            CALL_TIMEOUT_MS
          )
        ) ?? { content: [] }
      )
    }
  }
}
