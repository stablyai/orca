// MCP App views are read and served on the host that runs the chat's agent: its store holds what a
// view is shown, and its running agent is the view's only way to the MCP server.
// Older hosts lack these methods; clients then draw the tool call as before.

import type {
  AgentSessionCallMcpAppViewToolResult,
  AgentSessionReadMcpAppViewResourceResult,
  AgentSessionReadMcpAppViewResult
} from '../../../../../../shared/mcp-apps/mcp-app-view-record'
import {
  CallMcpAppViewToolParams,
  ReadMcpAppViewParams,
  ReadMcpAppViewResourceParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/agent-session-mcp-app-view-params'
import { mcpAppViewBackendOf } from '../../../../../native-chat/mcp-app-views/mcp-app-view-backend'
import { mcpAppViewRecords } from '../../../../../native-chat/mcp-app-views/mcp-app-view-records'
import {
  callMcpAppViewTool,
  readMcpAppView,
  readMcpAppViewResource,
  type McpAppViewServiceDeps
} from '../../../../../native-chat/mcp-app-views/mcp-app-view-service'
import { defineMethod, type RpcContext } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'

/** The store and, while the chat's agent runs, the agent as the view's backend. */
async function viewService(
  ctx: RpcContext,
  sessionId: string
): Promise<McpAppViewServiceDeps | null> {
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  const saved = host.deps.store.getRecord(sessionId)
  if (!saved) {
    return null
  }
  const adapter = host.deps.agents.registration(saved.provider)?.adapter
  // An agent still starting has no connection to ask yet.
  const running = host.agentRunning(sessionId) && host.reads?.agentStarting(sessionId) !== true
  return {
    store: mcpAppViewRecords(),
    backend: running ? mcpAppViewBackendOf(adapter, sessionId) : null
  }
}

const SESSION_NOT_FOUND = { ok: false as const, error: 'session_not_found' as const }

export const STRUCTURED_AGENT_SESSION_MCP_APP_VIEW_METHODS = [
  defineMethod({
    name: 'agentSession.readMcpAppView',
    permission: 'workspace',
    // Why not shared: a view is drawn for the chat's owner; a teammate keeps the tool call's text.
    share: 'not-shared',
    params: ReadMcpAppViewParams,
    handler: async (params, ctx): Promise<AgentSessionReadMcpAppViewResult> => {
      const service = await viewService(ctx, params.sessionId)
      return service ? readMcpAppView(service, params) : SESSION_NOT_FOUND
    }
  }),
  defineMethod({
    name: 'agentSession.callMcpAppViewTool',
    permission: 'workspace',
    // Why not shared: the call runs with the chat owner's agent and its permissions.
    share: 'not-shared',
    params: CallMcpAppViewToolParams,
    handler: async (params, ctx): Promise<AgentSessionCallMcpAppViewToolResult> => {
      const service = await viewService(ctx, params.sessionId)
      return service ? callMcpAppViewTool(service, params) : SESSION_NOT_FOUND
    }
  }),
  defineMethod({
    name: 'agentSession.readMcpAppViewResource',
    permission: 'workspace',
    share: 'not-shared',
    params: ReadMcpAppViewResourceParams,
    handler: async (params, ctx): Promise<AgentSessionReadMcpAppViewResourceResult> => {
      const service = await viewService(ctx, params.sessionId)
      return service ? readMcpAppViewResource(service, params) : SESSION_NOT_FOUND
    }
  })
]
