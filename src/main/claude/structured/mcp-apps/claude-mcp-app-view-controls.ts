// The two requests a host of MCP App views makes of Claude Code beyond `mcp_status`.

/** A view's call may wait for the person to answer a permission ask. */
const CALL_TIMEOUT_MS = 10 * 60_000
const READ_TIMEOUT_MS = 30_000

export type ClaudeMcpAppViewControls = {
  /** A tool's `ui://` document, read over the connection Claude Code itself made to the server. */
  readResource: (name: string, uri: string) => Promise<unknown>
  /** Runs a tool for a view, under the session's permission rules. */
  callViewTool: (tool: string, args: Record<string, unknown> | undefined) => Promise<unknown>
}

/** The control surface's own runner: one request to the CLI's query, with Orca's deadline. */
type RunClaudeControl = <T>(
  subtype: string,
  invoke: (query: unknown) => Promise<T>,
  timeoutMs?: number | null
) => Promise<T>

const missing = (subtype: string): Promise<never> =>
  Promise.reject(new Error(`this SDK exposes no ${subtype} request`))

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null

function readMcpResource(query: unknown, server: string, uri: string): Promise<unknown> {
  const read = isObject(query) && 'readMcpResource' in query ? query.readMcpResource : null
  return typeof read === 'function'
    ? Promise.resolve<unknown>(read.call(query, server, uri))
    : missing('mcp_read_resource')
}

/**
 * The server's own result comes back whole, and the call is decided by the session's permission
 * rules as the model's own call to that tool would be.
 * The SDK declares the `mcp_call` control request but gives Query no method for it.
 */
function mcpCall(
  query: unknown,
  tool: string,
  args: Record<string, unknown> | undefined
): Promise<unknown> {
  const request = isObject(query) && 'request' in query ? query.request : null
  if (typeof request !== 'function') {
    return missing('mcp_call')
  }
  return Promise.resolve<unknown>(
    request.call(query, {
      subtype: 'mcp_call',
      tool,
      arguments: args ?? {},
      result_not_for_model: true,
      check_permissions: true
    })
  ).then((reply) => (isObject(reply) && 'response' in reply ? reply.response : reply))
}

export function claudeMcpAppViewControls(run: RunClaudeControl): ClaudeMcpAppViewControls {
  return {
    readResource: (name, uri) =>
      run('mcp_read_resource', (query) => readMcpResource(query, name, uri), READ_TIMEOUT_MS),
    callViewTool: (tool, args) =>
      run('mcp_call', (query) => mcpCall(query, tool, args), CALL_TIMEOUT_MS)
  }
}

/** The view controls of a session's MCP controls; null for a control surface that has none. */
export function claudeMcpAppViewControlsOf(mcp: unknown): ClaudeMcpAppViewControls | null {
  if (!isObject(mcp) || !('readResource' in mcp) || !('callViewTool' in mcp)) {
    return null
  }
  const { readResource, callViewTool } = mcp
  return typeof readResource === 'function' && typeof callViewTool === 'function'
    ? {
        readResource: (name, uri) => Promise.resolve<unknown>(readResource.call(mcp, name, uri)),
        callViewTool: (tool, args) => Promise.resolve<unknown>(callViewTool.call(mcp, tool, args))
      }
    : null
}
