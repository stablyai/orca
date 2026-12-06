// What an agent's translator tells the host about a tool call that has a view.

import type { NativeChatMcpApp } from '../../../shared/mcp-apps/mcp-app-tool-ui'
import {
  MCP_APP_VIEW_RESULT_MAX_BYTES,
  mcpAppUtf8ByteLength,
  type McpAppToolDefinition,
  type McpAppToolResult,
  type McpAppViewRecord
} from '../../../shared/mcp-apps/mcp-app-view-record'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import {
  createMcpAppViewStore,
  mcpAppViewStoreRootFor,
  type McpAppViewStore
} from './mcp-app-view-store'

let hostStore: McpAppViewStore | undefined

/** The store of this host: the same state directory its chat journal is opened in. */
export function mcpAppViewRecords(): McpAppViewStore {
  hostStore ??= createMcpAppViewStore(mcpAppViewStoreRootFor(getProfileUserDataPath()))
  return hostStore
}

export type McpAppViewCall = {
  sessionId: string
  callId: string
  marker: NativeChatMcpApp
  input: unknown
  toolDefinition?: McpAppToolDefinition
}

function started(call: McpAppViewCall, current: McpAppViewRecord | null): McpAppViewRecord {
  return {
    ...current,
    version: 1,
    sessionId: call.sessionId,
    callId: call.callId,
    ...call.marker,
    input: call.input ?? current?.input ?? null,
    result: current?.result ?? null,
    ...(call.toolDefinition ? { toolDefinition: call.toolDefinition } : {}),
    savedAt: Date.now()
  }
}

// Why swallowed, the store's own failures too: a view is an extra on a tool call, and nothing
// about keeping it may reach the transcript that is being written.
function background(
  write: (store: McpAppViewStore) => Promise<unknown>,
  store?: McpAppViewStore
): void {
  try {
    void write(store ?? mcpAppViewRecords()).catch(() => undefined)
  } catch {
    // No store on this host: the call stays a plain tool call.
  }
}

/** A tool with a view was called; its result follows. */
export function recordMcpAppViewCall(call: McpAppViewCall, store?: McpAppViewStore): void {
  background(
    (records) => records.update(call.sessionId, call.callId, (current) => started(call, current)),
    store
  )
}

/** A deleted chat keeps no view records. */
export function forgetMcpAppViewRecords(sessionId: string, store?: McpAppViewStore): void {
  background((records) => records.removeSession(sessionId), store)
}

/** The call ended: with its full result, or with none (`null`). */
export function recordMcpAppViewResult(
  call: McpAppViewCall & { result: McpAppToolResult | null },
  store?: McpAppViewStore
): void {
  background((records) => {
    const { result } = call
    const tooLarge =
      result !== null &&
      mcpAppUtf8ByteLength(JSON.stringify(result)) > MCP_APP_VIEW_RESULT_MAX_BYTES
    return records.update(call.sessionId, call.callId, (current) => {
      // A result is recorded once: a replayed frame never overwrites it.
      if (current?.result || current?.cancelled || current?.resultTooLarge) {
        return null
      }
      return {
        ...started(call, current),
        result: tooLarge ? null : result,
        ...(tooLarge ? { resultTooLarge: true as const } : {}),
        ...(result === null ? { cancelled: true as const } : {})
      }
    })
  }, store)
}
