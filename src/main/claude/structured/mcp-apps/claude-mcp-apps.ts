import { McpAppPreviews } from '../../../native-chat/mcp-apps/mcp-app-previews'
import {
  readMcpAppToolResult,
  type AgentJournalMcpApp
} from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { McpAppCaptureQueue } from '../../../native-chat/mcp-apps/mcp-app-capture-queue'
import { captureMcpAppSnapshot } from '../../../native-chat/mcp-apps/mcp-app-snapshot'
import type { StructuredAgentSessionMcpApps } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ClaudeMcpControls } from '../../sdk-transport/claude-agent-sdk-control-requests'
import type { ClaudeSession } from '../claude-structured-session-state'
import { claudeMcpToolIndex, claudeMcpToolName } from './claude-mcp-tool-index'

// Without these the CLI lists no `_meta.ui` and can't read the app's document.
const CLAUDE_MCP_APP_CAPABILITIES = ['mcp_tool_ui_meta_v1', 'mcp_read_resource_v1']
// Without these an app's call would skip Claude's permission check or reach the model.
const CLAUDE_MCP_APP_CALL_CAPABILITIES = [
  'mcp_call_result_not_for_model_v1',
  'mcp_call_check_permissions_v1'
]
export type ClaudeMcpAppSource = { mcp: ClaudeMcpControls; capabilities: readonly string[] }

// Captures already made or under way, by tool use: a kept agent replays results it sent before.
const MAX_REMEMBERED_CAPTURES = 256
const captures = new Map<string, Promise<AgentJournalMcpApp | null>>()

function rememberCapture(key: string, capture: Promise<AgentJournalMcpApp | null>): void {
  captures.set(key, capture)
  const forget = () => {
    if (captures.get(key) === capture) {
      captures.delete(key)
    }
  }
  void capture.then((app) => {
    if (!app) {
      forget()
    }
  }, forget)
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
  private readonly queue = new McpAppCaptureQueue()

  constructor(
    private readonly source: () => ClaudeMcpAppSource | null,
    private readonly sessionId: string
  ) {}

  private captureKey(toolUseId: string): string {
    return JSON.stringify([this.sessionId, toolUseId])
  }

  private readonly previews = new McpAppPreviews()
  cancelPreviews(scope: 'root' | 'session'): void {
    this.previews.cancelAll(scope)
  }
  completing(id: string): AgentJournalMcpApp | undefined {
    return this.previews.completing(id)
  }
  preview(id: string): AgentJournalMcpApp | undefined {
    return this.previews.current(id)
  }
  start(
    call: { id: string; name: string; input: unknown },
    parent: string | null,
    attach: (app: AgentJournalMcpApp, previous?: string) => void
  ): void {
    if (!call.name.startsWith('mcp__') || captures.has(this.captureKey(call.id))) {
      return
    }
    const source = this.source()
    if (source && claudeSupportsMcpApps(source.capabilities)) {
      this.previews.start(
        call.id,
        (current) => this.capture(source, call, null, undefined, current),
        attach,
        parent !== null
      )
    }
  }

  observe(
    call: { id: string; name: string; input: unknown },
    toolUseResult: unknown,
    failed: boolean,
    attach: (mcpApp: AgentJournalMcpApp) => void
  ): void {
    const source = this.source()
    if (!call.name.startsWith('mcp__') && !this.preview(call.id)) {
      return
    }
    const key = this.captureKey(call.id)
    let capture = captures.get(key)
    if (!capture) {
      const value = readMcpAppToolResult(toolUseResult)
      const result = failed ? { ...value, content: value?.content ?? [], isError: true } : value
      const cancelled = result ? undefined : 'The tool ended without a result.'
      capture = this.previews.finish(call.id, result, cancelled, () =>
        source && claudeSupportsMcpApps(source.capabilities)
          ? this.capture(source, call, result, cancelled)
          : Promise.resolve(null)
      )
      rememberCapture(key, capture)
    }
    // A plain tool row is the fallback for any failure, the row's own rewrite included.
    void capture.then((mcpApp) => mcpApp && attach(mcpApp)).catch(() => {})
  }

  private async capture(
    source: ClaudeMcpAppSource,
    call: { id: string; name: string; input: unknown },
    result: ReturnType<typeof readMcpAppToolResult>,
    cancelled?: string,
    current?: () => boolean
  ): Promise<AgentJournalMcpApp | null> {
    // Only app tools wait their turn; a result from any other tool is let go here.
    const entry = await claudeMcpToolIndex(source.mcp).lookup(call.name)
    const app = entry?.app
    // A stalled server must not pile results up behind it; past this, rows stay plain.
    if (!entry || !app) {
      return null
    }
    const lane = result || cancelled ? this.queue.completion : this.queue.preview
    return lane.schedule(
      () =>
        captureMcpAppSnapshot(
          {
            server: entry.server,
            tool: entry.tool,
            resourceUri: app.resourceUri,
            toolDefinition: app.definition,
            input: call.input,
            result,
            cancelled
          },
          (server, uri) => source.mcp.readResource(server, uri)
        ),
      current
    )
  }
}

function liveMcp(
  sessions: ReadonlyMap<string, ClaudeSession>,
  sessionId: string
): ClaudeMcpAppSource & { check: () => void } {
  const session = sessions.get(sessionId)
  const mcp = session?.connection.closed ? undefined : session?.connection.mcp
  if (!session || !mcp) {
    throw new Error('Claude is not running in this chat. Send a message to start it again.')
  }
  const { connection } = session
  return {
    mcp,
    capabilities: session.capabilities,
    check: () => {
      if (
        sessions.get(sessionId) !== session ||
        session.connection !== connection ||
        connection.closed ||
        connection.mcp !== mcp ||
        !claudeSupportsMcpApps(session.capabilities, CLAUDE_MCP_APP_CALL_CAPABILITIES)
      ) {
        throw new Error('The Claude session has changed.')
      }
    }
  }
}

/** An app reaches only its own server, through the Claude process that ran its tool. */
export function createClaudeMcpApps(
  sessions: ReadonlyMap<string, ClaudeSession>
): StructuredAgentSessionMcpApps {
  return {
    prepareToolCall: async (sessionId, call) => {
      const { mcp, capabilities, check } = liveMcp(sessions, sessionId)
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
      return { check, invoke: () => mcp.callTool(qualified, call.arguments) }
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
