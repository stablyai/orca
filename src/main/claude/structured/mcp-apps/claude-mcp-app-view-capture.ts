// Marks a Claude tool call whose tool has a view, and keeps what its view will be shown.

import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatMcpApp } from '../../../../shared/mcp-apps/mcp-app-tool-ui'
import {
  readMcpAppToolResult,
  type McpAppToolResult
} from '../../../../shared/mcp-apps/mcp-app-view-record'
import {
  recordMcpAppViewCall,
  recordMcpAppViewResult,
  type McpAppViewCall
} from '../../../native-chat/mcp-app-views/mcp-app-view-records'
import type { ClaudeSession } from '../claude-structured-session-state'
import type { ClaudeToolUse } from '../journal/claude-structured-item-translation'
import {
  CLAUDE_MCP_TOOL_UI_META_CAPABILITY,
  claudeMcpAppToolCatalog,
  isClaudeMcpToolName,
  type ClaudeMcpAppTool,
  type ClaudeMcpAppToolCatalog
} from './claude-mcp-app-tool-catalog'

const ENDED_CALLS_KEPT = 256
const TOOL_LIST_STALE_MS = 30_000

export type ClaudeMcpAppViewCapture = {
  /**
   * A `tool_use` arrived: marks `body` when the tool is known to have a view. `republish` appends
   * `body` again, for a marker learned while the tool still runs.
   */
  toolStarted: (tool: ClaudeToolUse, body: AgentJournalItemBody, republish: () => void) => void
  /** Its result arrived. `republish` appends `body` again, for a marker learned after the fact. */
  toolEnded: (input: {
    tool: ClaudeToolUse
    failed: boolean
    output: string
    /** The frame's `tool_use_result`: the tool's own output, where the full result is. */
    raw: unknown
    body: AgentJournalItemBody
    republish: () => void
  }) => void
}

function fullResult(raw: unknown, output: string, failed: boolean): McpAppToolResult {
  const result = readMcpAppToolResult(raw) ?? {
    content: output ? [{ type: 'text', text: output }] : []
  }
  return failed ? { ...result, isError: true } : result
}

export function createClaudeMcpAppViewCapture(
  sessionId: string,
  currentSession: () => ClaudeSession | null
): ClaudeMcpAppViewCapture {
  const catalogOf = (): ClaudeMcpAppToolCatalog | null => {
    const session = currentSession()
    const mcp = session?.connection?.mcp
    return session && mcp && session.capabilities.includes(CLAUDE_MCP_TOOL_UI_META_CAPABILITY)
      ? claudeMcpAppToolCatalog(mcp)
      : null
  }

  const callOf = (
    tool: ClaudeToolUse,
    found: ClaudeMcpAppTool | null | undefined,
    body: AgentJournalItemBody
  ): McpAppViewCall | null => {
    const resourceUri = found?.ui.resourceUri
    if (!found || !resourceUri || body.kind !== 'tool-call') {
      return null
    }
    const marker: NativeChatMcpApp = { server: found.server, tool: found.name, resourceUri }
    body.mcpApp = marker
    return {
      sessionId,
      callId: tool.id,
      marker,
      input: tool.input,
      ...(found.definition ? { toolDefinition: found.definition } : {})
    }
  }

  // An unlisted server is read at once; a tool its listed server did not list, at most this often.
  const relearn = (catalog: ClaudeMcpAppToolCatalog, found: null | undefined): Promise<void> =>
    found === undefined ? catalog.refresh() : catalog.refreshIfStale(TOOL_LIST_STALE_MS)

  // Calls whose result arrived: a marker learned after that belongs to the result, not the start.
  const ended = new Set<string>()

  return {
    toolStarted: (tool, body, republish) => {
      const catalog = isClaudeMcpToolName(tool.name) ? catalogOf() : null
      if (!catalog) {
        return
      }
      const start = (found: ClaudeMcpAppTool | null | undefined): boolean => {
        const call = callOf(tool, found, body)
        if (call) {
          recordMcpAppViewCall(call)
        }
        return call !== null
      }
      const found = catalog.find(tool.name)
      if (found) {
        start(found)
        return
      }
      // A server that connected, or a listed server that gained this tool, since the last read:
      // learn its tools while this one runs, so its view can be drawn before the result.
      void relearn(catalog, found)
        .then(() => {
          if (!ended.has(tool.id) && start(catalog.find(tool.name))) {
            republish()
          }
        })
        .catch(() => undefined)
    },
    toolEnded: ({ tool, failed, output, raw, body, republish }) => {
      const catalog = isClaudeMcpToolName(tool.name) ? catalogOf() : null
      if (!catalog) {
        return
      }
      ended.add(tool.id)
      if (ended.size > ENDED_CALLS_KEPT) {
        ended.delete(ended.values().next().value ?? tool.id)
      }
      const record = (found: ClaudeMcpAppTool | null | undefined): boolean => {
        const call = callOf(tool, found, body)
        if (call) {
          recordMcpAppViewResult({ ...call, result: fullResult(raw, output, failed) })
        }
        return call !== null
      }
      const found = catalog.find(tool.name)
      if (found) {
        record(found)
        return
      }
      void relearn(catalog, found)
        .then(() => {
          if (record(catalog.find(tool.name))) {
            republish()
          }
        })
        .catch(() => undefined)
    }
  }
}
