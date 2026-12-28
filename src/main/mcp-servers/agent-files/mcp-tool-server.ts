// The SDK's Server would bundle its JSON Schema validator (ajv) into the `orca mcp` commands; a server
// that only offers tools needs only these answers.
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import {
  ErrorCode,
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  type CallToolResult,
  type JSONRPCMessage,
  type Tool
} from '@modelcontextprotocol/sdk/types.js'
import { errorMessage } from '#shared/errors/error-message'

/** A tool and what runs it: `call` checks its own arguments, returns JSON, and throws to refuse. */
export type McpTool = Omit<Tool, 'inputSchema'> & {
  /** JSON Schema of an object. */
  inputSchema: object
  call: (args: unknown) => Promise<unknown>
}

/** Answers on `transport` as an MCP server named orca that offers `tools`, or none. */
export function answerWithTools(
  transport: Transport,
  version: string,
  tools: readonly McpTool[]
): void {
  const answer = async (message: JSONRPCMessage & { method: string }) => {
    const params = 'params' in message ? message.params : undefined
    switch (message.method) {
      case 'initialize':
        return { result: initializeResult(params?.protocolVersion, version) }
      case 'ping':
        return { result: {} }
      case 'tools/list':
        return { result: { tools: tools.map(({ call: _call, ...tool }) => tool) } }
      case 'tools/call': {
        const tool = tools.find((entry) => entry.name === params?.name)
        return tool
          ? { result: await runTool(tool, params?.arguments ?? {}) }
          : { error: { code: ErrorCode.InvalidParams, message: 'Unknown tool' } }
      }
      default:
        return { error: { code: ErrorCode.MethodNotFound, message: 'Method not found' } }
    }
  }
  transport.onmessage = (message: JSONRPCMessage) => {
    if (!('method' in message) || !('id' in message)) {
      return
    }
    const { id } = message
    void answer(message)
      .then((body) => transport.send({ jsonrpc: '2.0', id, ...body }))
      .catch(() => {})
  }
}

/** A refusal is a tool result, not a protocol error, so the agent reads why. */
async function runTool(tool: McpTool, args: unknown): Promise<CallToolResult> {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await tool.call(args)) }] }
  } catch (error) {
    return { content: [{ type: 'text', text: errorMessage(error) }], isError: true }
  }
}

function initializeResult(requested: unknown, version: string) {
  return {
    protocolVersion:
      typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : LATEST_PROTOCOL_VERSION,
    capabilities: { tools: {} },
    serverInfo: { name: 'orca', version }
  }
}
