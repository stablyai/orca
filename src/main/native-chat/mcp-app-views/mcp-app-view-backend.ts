import type { McpAppToolUi } from '../../../shared/mcp-apps/mcp-app-tool-ui'
import type {
  McpAppToolDefinition,
  McpAppToolResult
} from '../../../shared/mcp-apps/mcp-app-view-record'

export type McpAppViewBackendFailure = 'not_running' | 'unsupported' | 'refused' | 'failed'

/** Why an agent could not serve a view's request. */
export class McpAppViewBackendError extends Error {
  constructor(
    readonly reason: McpAppViewBackendFailure,
    message?: string
  ) {
    super(message ?? reason)
  }
}

export type McpAppViewBackendTool = {
  name: string
  ui: McpAppToolUi
  definition?: McpAppToolDefinition
}

/**
 * A running agent session as a view's way to its MCP server: every request goes over the
 * connection the agent itself made, so a view reaches the same server, in the same state.
 */
export type McpAppViewBackend = {
  readonly canCallTools: boolean
  readonly canReadResources: boolean
  /** The contents of the `ui://` resource that draws a tool's result. */
  readView: (server: string, uri: string, callId: string) => Promise<unknown>
  /** The server's tools with their view metadata, which decides what a view may call. */
  listTools: (server: string) => Promise<McpAppViewBackendTool[]>
  /**
   * `modelCanCall`: the tool is open to the model too, so the agent's permission rules decide the
   * view's call as they would decide the model's. A tool only views may call runs without them.
   */
  callTool: (
    server: string,
    tool: string,
    args: Record<string, unknown> | undefined,
    access: { modelCanCall: boolean }
  ) => Promise<McpAppToolResult>
  readResource: (server: string, uri: string) => Promise<unknown>
}

/**
 * An agent's adapter serves views by having `mcpAppViewBackend(sessionId)`: the running session
 * as a backend, or null when the agent is at rest. An adapter without it has no views.
 */
export function mcpAppViewBackendOf(adapter: unknown, sessionId: string): McpAppViewBackend | null {
  const backendOf =
    typeof adapter === 'object' && adapter !== null && 'mcpAppViewBackend' in adapter
      ? adapter.mcpAppViewBackend
      : null
  if (typeof backendOf !== 'function') {
    return null
  }
  const backend: unknown = backendOf.call(adapter, sessionId)
  return isMcpAppViewBackend(backend) ? backend : null
}

function isMcpAppViewBackend(value: unknown): value is McpAppViewBackend {
  return (
    typeof value === 'object' &&
    value !== null &&
    'readView' in value &&
    'listTools' in value &&
    'callTool' in value &&
    'readResource' in value
  )
}

export function mcpAppViewBackendFailure(error: unknown): McpAppViewBackendError {
  return error instanceof McpAppViewBackendError
    ? error
    : new McpAppViewBackendError('failed', error instanceof Error ? error.message : String(error))
}
