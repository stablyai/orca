// The two requests a host of MCP App views makes of Claude Code beyond `mcp_status`.

/** A view's call may wait for the person to answer a permission ask. */
const CALL_TIMEOUT_MS = 10 * 60_000
const READ_TIMEOUT_MS = 30_000

/** `checkPermissions`: decide the call by the session's permission rules, asking when they say so. */
export type ClaudeMcpAppViewCallOptions = { checkPermissions: boolean }

export type ClaudeMcpAppViewControls = {
  /** A tool's `ui://` document, read over the connection Claude Code itself made to the server. */
  readResource: (name: string, uri: string) => Promise<unknown>
  /** Runs a tool for a view; the server's whole result comes back, not the model's copy. */
  callViewTool: (
    tool: string,
    args: Record<string, unknown> | undefined,
    options: ClaudeMcpAppViewCallOptions
  ) => Promise<unknown>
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
 * The SDK declares the `mcp_call` control request but gives Query no method for it.
 * Why a permission check costs the structured result: a checked call also runs the session's
 * PostToolUse hooks (Orca installs one for agent status), and with a hook Claude Code answers with
 * the text content only.
 */
function mcpCall(
  query: unknown,
  tool: string,
  args: Record<string, unknown> | undefined,
  options: ClaudeMcpAppViewCallOptions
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
      ...(options.checkPermissions ? { check_permissions: true } : {})
    })
  ).then((reply) => (isObject(reply) && 'response' in reply ? reply.response : reply))
}

export function claudeMcpAppViewControls(run: RunClaudeControl): ClaudeMcpAppViewControls {
  return {
    readResource: (name, uri) =>
      run('mcp_read_resource', (query) => readMcpResource(query, name, uri), READ_TIMEOUT_MS),
    callViewTool: (tool, args, options) =>
      run('mcp_call', (query) => mcpCall(query, tool, args, options), CALL_TIMEOUT_MS)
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
        callViewTool: (tool, args, options) =>
          Promise.resolve<unknown>(callViewTool.call(mcp, tool, args, options))
      }
    : null
}
