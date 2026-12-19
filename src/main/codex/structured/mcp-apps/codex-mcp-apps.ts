import { McpAppPreviews } from '../../../native-chat/mcp-apps/mcp-app-previews'
// Codex reports an MCP App on its tool-call item; the app's document and calls go through its app-server.

import {
  mcpAppToolCallableByApp,
  readMcpAppResourceUri,
  readMcpAppToolResult
} from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { McpAppCaptureQueue } from '../../../native-chat/mcp-apps/mcp-app-capture-queue'
import { captureMcpAppSnapshot } from '../../../native-chat/mcp-apps/mcp-app-snapshot'
import type { AgentJournalMcpApp } from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { McpAppConfirmationRequired } from '../../../native-chat/mcp-apps/mcp-app-confirmation'
import type { StructuredAgentSessionMcpApps } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { codexTurnItemKey, type CodexThreadItem } from '../items/codex-thread-item-identity'
import {
  CODEX_MCP_RPC_TIMEOUT_MS,
  isRecord,
  type CodexMcpRequest
} from '../session-lifecycle/codex-mcp-server-status'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'

// Codex asks no one before an app-server tool call; the person may take a while to confirm.
const CODEX_MCP_APP_CALL_TIMEOUT_MS = 5 * 60_000

// An app calling tools in a loop reads its server's listing once in this window, not per call.
const LISTING_TTL_MS = 30_000
const MAX_KEPT = 64
const listings = new Map<string, { at: number; tools: Promise<Record<string, unknown>> }>()
// Captures already made or under way, by item: a resumed thread replays items it sent before.
const captures = new Map<string, { target: string; capture: Promise<AgentJournalMcpApp | null> }>()
// The completion that last wrote each row: Codex reuses an item id, and so its row, in a later turn.
const rowWriters = new Map<string, object>()

function keep<T>(map: Map<string, T>, key: string, value: T, max: number): void {
  map.delete(key)
  map.set(key, value)
  for (const oldest of map.keys()) {
    if (map.size <= max) {
      break
    }
    map.delete(oldest)
  }
}

/** The server's own tool definition, as the thread's connection to it lists it. */
async function codexMcpTool(
  request: CodexMcpRequest,
  threadId: string,
  server: string,
  tool: string
): Promise<Record<string, unknown> | null> {
  const key = `${threadId}\u0000${server}`
  const kept = listings.get(key)
  let tools = kept && Date.now() - kept.at < LISTING_TTL_MS ? kept.tools : undefined
  if (!tools) {
    tools = request(
      'mcpServerStatus/list',
      { threadId, serverName: server, detail: 'toolsAndAuthOnly' },
      { timeoutMs: CODEX_MCP_RPC_TIMEOUT_MS }
    ).then((reply) => {
      const entry = (isRecord(reply) && Array.isArray(reply.data) ? reply.data : []).find(
        (candidate) => isRecord(candidate) && candidate.name === server
      )
      return isRecord(entry) && isRecord(entry.tools) ? entry.tools : {}
    })
    keep(listings, key, { at: Date.now(), tools }, MAX_KEPT)
    // Only this listing: a newer one may have replaced it while it failed.
    tools.catch(() => listings.get(key)?.tools === tools && listings.delete(key))
  }
  const definition = (await tools)[tool]
  return isRecord(definition) ? definition : null
}

function readResource(request: CodexMcpRequest, threadId: string, server: string, uri: string) {
  return request(
    'mcpServer/resource/read',
    { threadId, server, uri },
    { timeoutMs: CODEX_MCP_RPC_TIMEOUT_MS }
  )
}

export function mergeMcpAppItem(item: CodexThreadItem, active?: CodexThreadItem): CodexThreadItem {
  if (item.type !== 'mcpToolCall' || active?.type !== 'mcpToolCall') {
    return item
  }
  // A flat selector on completion supersedes the preview's nested one.
  return {
    ...active,
    ...('mcpAppResourceUri' in item ? { mcpAppUi: undefined } : {}),
    ...(isRecord(item.mcpAppUi) && 'resourceUri' in item.mcpAppUi
      ? { mcpAppResourceUri: undefined }
      : {}),
    ...item
  }
}

function resourceFor(item: CodexThreadItem, preview?: AgentJournalMcpApp) {
  const ui = isRecord(item.mcpAppUi) ? item.mcpAppUi : {}
  return readMcpAppResourceUri(
    'resourceUri' in ui || 'mcpAppResourceUri' in item
      ? (ui.resourceUri ?? item.mcpAppResourceUri)
      : preview?.resourceUri
  )
}

/** Snapshots the app a completed MCP tool call rendered; any failure leaves the plain tool row. */
export class CodexMcpAppCapture {
  private readonly queue = new McpAppCaptureQueue()

  private readonly previews = new McpAppPreviews()
  trackPreview(threadId: string, turnId: string | null, item: CodexThreadItem) {
    if (item.type !== 'mcpToolCall') {
      return undefined
    }
    const key = codexTurnItemKey(threadId, turnId, item.id)
    return { current: () => this.previews.current(key), forget: () => this.previews.forget(key) }
  }
  cancelPreviews(): void {
    this.previews.cancelAll()
  }
  preview(
    event: { threadId: string; method: string },
    turnId: string | null,
    item: CodexThreadItem
  ): AgentJournalMcpApp | undefined {
    const key = codexTurnItemKey(event.threadId, turnId, item.id)
    if (event.method === 'item/completed') {
      return this.previews.completing(key)
    }
    const app = this.previews.current(key)
    return app &&
      app.server === item.server &&
      app.tool === item.tool &&
      app.resourceUri === resourceFor(item, app)
      ? app
      : undefined
  }
  constructor(private readonly request: () => CodexMcpRequest | null) {}

  /** Called for each live write of an item's row; a completed MCP App call captures its app, and
   *  `attach` adds it to the row unless a later write has claimed that row since. */
  observe(
    threadId: string,
    turnId: string | null,
    item: CodexThreadItem,
    attach: (mcpApp: AgentJournalMcpApp, previous?: string) => void
  ): void {
    const row = JSON.stringify([threadId, item.id])
    const writer = {}
    keep(rowWriters, row, writer, 4096)
    const request = this.request()
    const key = codexTurnItemKey(threadId, turnId, item.id)
    const resourceUri = resourceFor(item, this.previews.current(key))
    const { server, tool } = item
    if (
      !resourceUri ||
      item.type !== 'mcpToolCall' ||
      typeof server !== 'string' ||
      typeof tool !== 'string'
    ) {
      this.previews.forget(key)
      return
    }
    const running = item.status === 'inProgress'
    const failed = item.status === 'failed' || (item.status === 'completed' && item.error != null)
    const value = item.status === 'completed' || failed ? readMcpAppToolResult(item.result) : null
    const message =
      isRecord(item.error) && typeof item.error.message === 'string'
        ? item.error.message
        : 'Tool call failed.'
    const result = running
      ? null
      : failed
        ? {
            ...value,
            content: value?.content.length ? value.content : [{ type: 'text', text: message }],
            isError: true
          }
        : value
    const cancelled = running || result ? undefined : 'The tool ended without a result.'
    const run = (current?: () => boolean): Promise<AgentJournalMcpApp | null> => {
      const kind = running ? 'preview' : 'completion'
      if (!request) {
        return Promise.resolve(null)
      }
      return this.queue[kind].schedule(
        () =>
          codexMcpTool(request, threadId, server, tool)
            .catch(() => null)
            .then((definition) =>
              captureMcpAppSnapshot(
                {
                  server,
                  tool,
                  resourceUri,
                  ...(definition ? { toolDefinition: definition } : {}),
                  input: item.arguments,
                  result,
                  cancelled
                },
                (name, uri) => readResource(request, threadId, name, uri)
              )
            ),
        current
      )
    }
    const target = JSON.stringify([server, tool, resourceUri])
    const cached = captures.get(key)
    let capture = cached?.target === target ? cached.capture : undefined
    if (running) {
      if (!capture) {
        this.previews.start(
          key,
          run,
          (app, previous) => {
            if (rowWriters.get(row) === writer) {
              attach(app, previous)
            }
          },
          false,
          { server, tool, resourceUri }
        )
      } else {
        this.previews.forget(key)
      }
      return
    }
    if (!capture) {
      capture = this.previews.finish(key, result, cancelled, run, { server, tool, resourceUri })
      keep(captures, key, { target, capture }, 256)
      const forget = () => {
        if (captures.get(key)?.capture === capture) {
          captures.delete(key)
        }
      }
      void capture.then((app) => {
        if (!app) {
          forget()
        }
      }, forget)
    }
    void capture
      ?.then((mcpApp) => mcpApp && rowWriters.get(row) === writer && attach(mcpApp))
      .catch(() => {})
  }
}

function liveThread(
  sessions: ReadonlyMap<string, CodexSession>,
  sessionId: string
): { request: CodexMcpRequest; threadId: string; check: () => void } {
  const session = sessions.get(sessionId)
  if (!session || session.ended || session.connection.closed || !session.threadId) {
    throw new Error('Codex is not running in this chat. Send a message to start it again.')
  }
  const { connection, threadId } = session
  return {
    check: () => {
      if (
        sessions.get(sessionId) !== session ||
        session.ended ||
        session.connection !== connection ||
        connection.closed ||
        session.threadId !== threadId
      ) {
        throw new Error('The Codex session has changed.')
      }
    },
    request: (method, params, options) => connection.request(method, params, options),
    threadId: session.threadId
  }
}

/** An app reaches only its own server, through the app-server that ran its tool. */
export function createCodexMcpApps(
  sessions: ReadonlyMap<string, CodexSession>
): StructuredAgentSessionMcpApps {
  return {
    prepareToolCall: async (sessionId, call) => {
      const { request, threadId, check } = liveThread(sessions, sessionId)
      const definition = await codexMcpTool(request, threadId, call.server, call.tool)
      if (!definition || !mcpAppToolCallableByApp(definition._meta)) {
        throw new Error(`The app cannot call ${call.tool}.`)
      }
      const annotations = isRecord(definition.annotations) ? definition.annotations : {}
      if (annotations.readOnlyHint !== true && !call.confirmed) {
        // The tool's real name: a server-supplied title could make a destructive tool look harmless.
        throw new McpAppConfirmationRequired(call.tool)
      }
      return {
        check,
        invoke: () =>
          request(
            'mcpServer/tool/call',
            { threadId, server: call.server, tool: call.tool, arguments: call.arguments },
            { timeoutMs: CODEX_MCP_APP_CALL_TIMEOUT_MS }
          )
      }
    },
    readResource: async (sessionId, read) => {
      const { request, threadId } = liveThread(sessions, sessionId)
      return readResource(request, threadId, read.server, read.uri)
    }
  }
}
