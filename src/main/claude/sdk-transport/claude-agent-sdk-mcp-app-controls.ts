import type { ClaudeControlQuery } from './claude-agent-sdk-control-requests'

export type ClaudeMcpAppControls = {
  /** A `ui://` resource, read by the CLI from the server it dialed; the reply is untrusted HTML. */
  readResource: (name: string, uri: string) => Promise<unknown>
  /** An MCP App's own tool call: Claude decides it as the model's call, and its result stays out
   *  of the model's context. `tool` is the qualified `mcp__server__tool` name. */
  callTool: (tool: string, args: Record<string, unknown>) => Promise<unknown>
}

type RunControl = <T>(
  subtype: string,
  invoke: (query: ClaudeControlQuery) => Promise<T>,
  timeoutMs?: number | null
) => Promise<T>

// MCP App tools wait on the person when Claude asks first.
const CLAUDE_MCP_APP_CALL_TIMEOUT_MS = 5 * 60_000

// Both the SDK's query and a kept agent's send a raw control request this way; mcp_call has no method.
function claudeQueryControlRequester(
  query: ClaudeControlQuery
): ((request: Record<string, unknown>) => Promise<unknown>) | null {
  const request = 'request' in query ? query.request : null
  return typeof request === 'function'
    ? async (body) => {
        const reply: unknown = await request.call(query, body)
        return typeof reply === 'object' && reply !== null && 'response' in reply
          ? reply.response
          : undefined
      }
    : null
}

export function createClaudeMcpAppControls(
  run: RunControl,
  missing: (subtype: string) => Promise<never>
): ClaudeMcpAppControls {
  return {
    readResource: (name, uri) =>
      run(
        'mcp_read_resource',
        (query) => {
          const read = 'readMcpResource' in query ? query.readMcpResource : null
          return typeof read === 'function'
            ? Promise.resolve(read.call(query, name, uri))
            : missing('mcp_read_resource')
        },
        30_000
      ),
    callTool: (tool, args) =>
      run(
        'mcp_call',
        (query) => {
          const send = claudeQueryControlRequester(query)
          return send
            ? send({
                subtype: 'mcp_call',
                tool,
                arguments: args,
                result_not_for_model: true,
                check_permissions: true,
                // An app reads a tool's own failure as a result; without this the CLI fails the request.
                soft_error_result: true
              })
            : missing('mcp_call')
        },
        CLAUDE_MCP_APP_CALL_TIMEOUT_MS
      )
  }
}
