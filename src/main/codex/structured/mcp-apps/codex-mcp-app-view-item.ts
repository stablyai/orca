// What a Codex `mcpToolCall` item says about its tool's view and its full result.

import { isMcpAppViewUri, type NativeChatMcpApp } from '../../../../shared/mcp-apps/mcp-app-tool-ui'
import {
  mcpAppToolErrorResult,
  readMcpAppToolResult,
  type McpAppToolResult
} from '../../../../shared/mcp-apps/mcp-app-view-record'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'

export const CODEX_MCP_TOOL_CALL_ITEM = 'mcpToolCall'

/** The marker of a call whose tool descriptor names a view; `mcpAppResourceUri` is the older field. */
export function codexMcpAppMarker(item: Record<string, unknown>): NativeChatMcpApp | null {
  const server = readString(item, 'server')
  const tool = readString(item, 'tool')
  const resourceUri =
    readString(readRecord(item.mcpAppUi), 'resourceUri') ?? readString(item, 'mcpAppResourceUri')
  return server && tool && isMcpAppViewUri(resourceUri) ? { server, tool, resourceUri } : null
}

/** The call's full result, an error result for a call that failed, or null while it runs. */
export function codexMcpAppToolResult(item: Record<string, unknown>): McpAppToolResult | null {
  const failure = readString(readRecord(item.error), 'message')
  if (failure !== null) {
    return mcpAppToolErrorResult(failure)
  }
  return readMcpAppToolResult(item.result)
}
