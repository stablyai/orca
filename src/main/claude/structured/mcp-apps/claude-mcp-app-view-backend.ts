// A running Claude session as an MCP App view's way to its server.

import { readMcpAppToolResult } from '../../../../shared/mcp-apps/mcp-app-view-record'
import {
  McpAppViewBackendError,
  type McpAppViewBackend
} from '../../../native-chat/mcp-app-views/mcp-app-view-backend'
import {
  ClaudeControlRequestTimeoutError,
  isClaudeQueryClosed
} from '../../sdk-transport/claude-agent-sdk-control-requests'
import type { ClaudeSession } from '../claude-structured-session-state'
import {
  CLAUDE_MCP_READ_RESOURCE_CAPABILITY,
  CLAUDE_MCP_TOOL_UI_META_CAPABILITY,
  CLAUDE_MCP_VIEW_CALL_CAPABILITIES,
  claudeMcpAppToolCatalog,
  claudeMcpToolName
} from './claude-mcp-app-tool-catalog'
import { claudeMcpAppViewControlsOf } from './claude-mcp-app-view-controls'

// How Claude Code words a call it refused before the server saw it.
const REFUSED_PREFIX = 'The tool did not run:'

function failure(error: unknown): McpAppViewBackendError {
  const message = error instanceof Error ? error.message : String(error)
  if (isClaudeQueryClosed(error)) {
    return new McpAppViewBackendError('not_running')
  }
  if (error instanceof ClaudeControlRequestTimeoutError) {
    return new McpAppViewBackendError('failed', 'Claude did not answer in time.')
  }
  if (message.includes('exposes no')) {
    return new McpAppViewBackendError('unsupported')
  }
  return new McpAppViewBackendError(
    message.includes(REFUSED_PREFIX) ? 'refused' : 'failed',
    message
  )
}

/** Null when the session is not running, or its CLI does not report a tool's view. */
export function claudeMcpAppViewBackend(
  session: ClaudeSession | undefined
): McpAppViewBackend | null {
  const connection = session?.connection
  const mcp = connection?.mcp
  if (!session || !connection || connection.closed || !mcp) {
    return null
  }
  const has = (capability: string): boolean => session.capabilities.includes(capability)
  if (!has(CLAUDE_MCP_TOOL_UI_META_CAPABILITY)) {
    return null
  }
  const controls = claudeMcpAppViewControlsOf(mcp)
  const canRead = controls !== null && has(CLAUDE_MCP_READ_RESOURCE_CAPABILITY)
  const canCall = controls !== null && CLAUDE_MCP_VIEW_CALL_CAPABILITIES.every(has)
  const catalog = claudeMcpAppToolCatalog(mcp)
  const asked = async <T>(run: () => Promise<T>): Promise<T> => {
    if (connection.closed) {
      throw new McpAppViewBackendError('not_running')
    }
    try {
      return await run()
    } catch (error) {
      throw failure(error)
    }
  }
  const read = (server: string, uri: string): Promise<unknown> => {
    if (!controls || !canRead) {
      return Promise.reject(new McpAppViewBackendError('unsupported'))
    }
    return asked(async () => {
      const reply = await controls.readResource(server, uri)
      return typeof reply === 'object' && reply !== null && 'contents' in reply
        ? reply.contents
        : []
    })
  }
  return {
    canCallTools: canCall,
    canReadResources: canRead,
    readView: read,
    // Claude Code reads only `ui://` resources for a host; it refuses any other URI itself.
    readResource: read,
    listTools: (server) =>
      asked(async () => {
        await catalog.refresh()
        return catalog.toolsOf(server)
      }),
    callTool: (server, tool, args, { modelCanCall }) => {
      if (!controls || !canCall) {
        return Promise.reject(new McpAppViewBackendError('unsupported'))
      }
      return asked(async () => {
        const reply = await controls.callViewTool(claudeMcpToolName(server, tool), args, {
          checkPermissions: modelCanCall
        })
        return readMcpAppToolResult(reply) ?? { content: [] }
      })
    }
  }
}
