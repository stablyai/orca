// Keeps what the view of a Codex MCP tool call will be shown, as its item starts and completes.

import {
  recordMcpAppViewCall,
  recordMcpAppViewResult
} from '../../../native-chat/mcp-app-views/mcp-app-view-records'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import {
  CODEX_MCP_TOOL_CALL_ITEM,
  codexMcpAppMarker,
  codexMcpAppToolResult
} from './codex-mcp-app-view-item'

/** One app-server notification of a session; anything but an MCP tool call with a view is ignored. */
export function observeCodexMcpAppViewItem(
  sessionId: string,
  method: string,
  params: unknown
): void {
  if (method !== 'item/started' && method !== 'item/completed') {
    return
  }
  const item = readRecord(readRecord(params).item)
  const callId = readString(item, 'id')
  if (item.type !== CODEX_MCP_TOOL_CALL_ITEM || !callId) {
    return
  }
  const marker = codexMcpAppMarker(item)
  if (!marker) {
    return
  }
  const call = { sessionId, callId, marker, input: item.arguments ?? null }
  if (method === 'item/started') {
    recordMcpAppViewCall(call)
  } else {
    recordMcpAppViewResult({ ...call, result: codexMcpAppToolResult(item) })
  }
}
