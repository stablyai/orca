import {
  readMcpAppToolResult,
  type AgentJournalMcpApp
} from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { captureMcpAppSnapshot } from '../../../native-chat/mcp-apps/mcp-app-snapshot'
import type { ClaudeMcpControls } from '../../sdk-transport/claude-agent-sdk-control-requests'
import { claudeMcpToolIndex } from './claude-mcp-tool-index'

// Without these the CLI lists no `_meta.ui` and can't read the app's document.
const CLAUDE_MCP_APP_CAPABILITIES = ['mcp_tool_ui_meta_v1', 'mcp_read_resource_v1']
export type ClaudeMcpAppSource = { mcp: ClaudeMcpControls; capabilities: readonly string[] }

// Captures already made or under way, by tool use: a kept agent replays results it sent before.
const MAX_REMEMBERED_CAPTURES = 256
const MAX_QUEUED_CAPTURES = 4
const captures = new Map<string, Promise<AgentJournalMcpApp | null>>()

function rememberCapture(toolUseId: string, capture: Promise<AgentJournalMcpApp | null>): void {
  captures.set(toolUseId, capture)
  for (const oldest of captures.keys()) {
    if (captures.size <= MAX_REMEMBERED_CAPTURES) {
      break
    }
    captures.delete(oldest)
  }
}

export function claudeSupportsMcpApps(
  capabilities: readonly string[],
  required: readonly string[] = CLAUDE_MCP_APP_CAPABILITIES
): boolean {
  return required.every((capability) => capabilities.includes(capability))
}

/** Snapshots the app an MCP tool call rendered; any failure leaves the plain tool row. */
export class ClaudeMcpAppCapture {
  // One capture at a time, so a burst of results holds one document in memory, not one each.
  private queue: Promise<unknown> = Promise.resolve()
  private queued = 0

  constructor(private readonly source: () => ClaudeMcpAppSource | null) {}

  observe(
    call: { id: string; name: string; input: unknown },
    toolUseResult: unknown,
    failed: boolean,
    attach: (mcpApp: AgentJournalMcpApp) => void
  ): void {
    const source = this.source()
    if (failed || !call.name.startsWith('mcp__') || !source) {
      return
    }
    if (!claudeSupportsMcpApps(source.capabilities)) {
      return
    }
    let capture = captures.get(call.id)
    if (!capture) {
      capture = this.capture(source, call, toolUseResult)
      rememberCapture(call.id, capture)
    }
    // A plain tool row is the fallback for any failure, the row's own rewrite included.
    void capture.then((mcpApp) => mcpApp && attach(mcpApp)).catch(() => {})
  }

  private async capture(
    source: ClaudeMcpAppSource,
    call: { id: string; name: string; input: unknown },
    toolUseResult: unknown
  ): Promise<AgentJournalMcpApp | null> {
    // Only app tools wait their turn; a result from any other tool is let go here.
    const entry = await claudeMcpToolIndex(source.mcp).lookup(call.name)
    const app = entry?.app
    // A stalled server must not pile results up behind it; past this, rows stay plain.
    if (!entry || !app) {
      return null
    }
    if (this.queued >= MAX_QUEUED_CAPTURES) {
      // Not remembered: a replay of this result may capture it once the queue drains.
      captures.delete(call.id)
      return null
    }
    this.queued++
    const result = readMcpAppToolResult(toolUseResult)
    const run = this.queue.then(() =>
      captureMcpAppSnapshot(
        {
          server: entry.server,
          tool: entry.tool,
          resourceUri: app.resourceUri,
          toolDefinition: app.definition,
          input: call.input,
          result
        },
        (server, uri) => source.mcp.readResource(server, uri)
      )
    )
    this.queue = run.catch(() => null).finally(() => this.queued--)
    return run
  }
}
