import {
  readMcpAppToolResult,
  type AgentJournalMcpApp
} from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { captureMcpAppSnapshot } from '../../../native-chat/mcp-apps/mcp-app-snapshot'
import type { StructuredAgentSessionMcpApps } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ClaudeMcpControls } from '../../sdk-transport/claude-agent-sdk-control-requests'
import type { ClaudeSession } from '../claude-structured-session-state'
import { claudeMcpToolIndex, claudeMcpToolName } from './claude-mcp-tool-index'

// Without these the CLI lists no `_meta.ui` and can't read the app's document.
const CLAUDE_MCP_APP_CAPABILITIES = ['mcp_tool_ui_meta_v1', 'mcp_read_resource_v1']
// Without these an app's call would skip Claude's permission check or reach the model.
export const CLAUDE_MCP_APP_CALL_CAPABILITIES = [
  'mcp_call_result_not_for_model_v1',
  'mcp_call_check_permissions_v1'
]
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

function liveMcp(
  sessions: ReadonlyMap<string, ClaudeSession>,
  sessionId: string
): ClaudeMcpAppSource {
  const session = sessions.get(sessionId)
  const mcp = session?.connection.closed ? undefined : session?.connection.mcp
  if (!session || !mcp) {
    throw new Error('Claude is not running in this chat. Send a message to start it again.')
  }
  return { mcp, capabilities: session.capabilities }
}

/** An app reaches only its own server, through the Claude process that ran its tool. */
export function createClaudeMcpApps(
  sessions: ReadonlyMap<string, ClaudeSession>
): StructuredAgentSessionMcpApps {
  return {
    callTool: async (sessionId, call) => {
      const { mcp, capabilities } = liveMcp(sessions, sessionId)
      if (!claudeSupportsMcpApps(capabilities, CLAUDE_MCP_APP_CALL_CAPABILITIES)) {
        throw new Error(
          'This Claude Code version cannot run tools for apps. Update it to use this.'
        )
      }
      const qualified = claudeMcpToolName(call.server, call.tool)
      const entry = await claudeMcpToolIndex(mcp).lookup(qualified, true)
      // Tool names fold to one Claude name (`foo.bar`, `foo_bar`), so the listed name must match too.
      if (entry?.server !== call.server || entry.tool !== call.tool || !entry.callableByApp) {
        throw new Error(`The app cannot call ${call.tool}.`)
      }
      const result = readMcpAppToolResult(await mcp.callTool(qualified, call.arguments))
      if (!result) {
        throw new Error(`${call.tool} returned no result.`)
      }
      return result
    },
    readResource: (sessionId, read) =>
      liveMcp(sessions, sessionId).mcp.readResource(read.server, read.uri)
  }
}

const isTextPart = (part: unknown): part is { type: 'text'; text: string } =>
  typeof part === 'object' &&
  part !== null &&
  'type' in part &&
  part.type === 'text' &&
  'text' in part &&
  typeof part.text === 'string'

/** Claude reads only a prompt's last text block, so the context leads that block. */
export function withClaudeMcpAppContext(
  content: unknown[],
  context: string | null | undefined
): unknown[] {
  if (!context) {
    return content
  }
  // Claude attaches the file an `@path` names after a space or at the start; the app's words name
  // none, so a zero-width space keeps each `@` from following one. The person's own mentions stay.
  const inert = context.replaceAll('@', '\u200B@')
  const last = content.findLastIndex(isTextPart)
  const part = content[last]
  return isTextPart(part)
    ? content.with(last, { ...part, text: `${inert}\n\n${part.text}` })
    : [...content, { type: 'text', text: inert }]
}
