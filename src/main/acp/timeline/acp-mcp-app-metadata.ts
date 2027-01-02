// OpenCode reports the MCP App a completed tool call rendered on `rawOutput.metadata.mcpApp`.

import {
  readMcpAppResourceUri,
  readMcpAppToolResult,
  type McpAppToolResult
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { isPlainRecord } from '../../../shared/validation/plain-record'

export type AcpMcpAppMetadata = {
  server: string
  resourceUri: string
  /** The server's own tool name, without OpenCode's `<server>_` prefix. */
  tool: string
  input: unknown
  result: McpAppToolResult
}

/** Strip OpenCode's sanitized server prefix from an MCP tool name (`demo_mcp_widget` → `widget`). */
export function mcpToolNameForServer(name: string, server: string): string {
  const prefix = `${server.replace(/[^a-zA-Z0-9_-]/g, '_')}_`
  return name.startsWith(prefix) ? name.slice(prefix.length) : name
}

export function readAcpMcpAppMetadata(update: {
  name?: string | null
  rawInput?: unknown
  rawOutput?: unknown
}): AcpMcpAppMetadata | null {
  const raw = isPlainRecord(update.rawOutput) ? update.rawOutput : null
  const metadata = raw && isPlainRecord(raw.metadata) ? raw.metadata : null
  const app = metadata && isPlainRecord(metadata.mcpApp) ? metadata.mcpApp : null
  if (!app) {
    return null
  }
  const server = typeof app.server === 'string' && app.server.trim() ? app.server.trim() : null
  const resourceUri = readMcpAppResourceUri(app.resourceUri)
  if (!server || !resourceUri) {
    return null
  }
  return {
    server,
    resourceUri,
    tool: mcpToolNameForServer(update.name ?? '', server),
    input: update.rawInput ?? null,
    result:
      readMcpAppToolResult({
        content: app.content,
        structuredContent: app.structuredContent,
        _meta: app.meta
      }) ?? { content: [] }
  }
}
