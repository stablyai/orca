// Codex reports an MCP App on its tool-call item; the app's document and calls go through its app-server.

import {
  mcpAppToolCallableByApp,
  readMcpAppResourceUri,
  readMcpAppToolResult
} from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import {
  captureMcpAppSnapshot,
  type HostedMcpResourceTarget
} from '../../../native-chat/mcp-apps/mcp-app-snapshot'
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
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import {
  captureCodexResourceLinks,
  hostedMcpResourceTarget,
  readCodexResourceLink
} from './codex-mcp-resource-links'

// Codex asks no one before an app-server tool call; the person may take a while to confirm.
const CODEX_MCP_APP_CALL_TIMEOUT_MS = 5 * 60_000

// An app calling tools in a loop reads its server's listing once in this window, not per call.
const LISTING_TTL_MS = 30_000
const MAX_KEPT = 64
const MAX_QUEUED_CAPTURES = 4
const listings = new Map<string, { at: number; tools: Promise<Record<string, unknown>> }>()
// Captures already made or under way, by item: a resumed thread replays items it sent before.
const captures = new Map<string, Promise<AgentJournalMcpApp | null>>()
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

function readResource(
  request: CodexMcpRequest,
  threadId: string,
  server: string,
  uri: string,
  routing: { originCallId: string } | { target: HostedMcpResourceTarget } | undefined
) {
  return request(
    'mcpServer/resource/read',
    { threadId, server, uri, ...routing },
    { timeoutMs: CODEX_MCP_RPC_TIMEOUT_MS }
  )
}

/** Snapshots the app a completed MCP tool call rendered; any failure leaves the plain tool row. */
export class CodexMcpAppCapture {
  // One capture at a time, so a burst of results holds one document in memory, not one each.
  private queue: Promise<unknown> = Promise.resolve()
  private queued = 0

  constructor(
    private readonly request: () => CodexMcpRequest | null,
    private readonly connectionForThread?: (
      threadId: string
    ) => CodexAppServerConnection | null | undefined
  ) {}

  withResourceLinks(
    threadId: string,
    item: CodexThreadItem,
    body: AgentJournalItemBody
  ): AgentJournalItemBody {
    const connection = this.connectionForThread?.(threadId)
    if (!connection || body.kind !== 'tool-call') {
      return body
    }
    const links = captureCodexResourceLinks(connection, threadId, item)
    return links.length ? { ...body, mcpResourceLinks: links } : body
  }

  /** Called for each live write of an item's row; a completed MCP App call captures its app, and
   *  `attach` adds it to the row unless a later write has claimed that row since. */
  observe(
    threadId: string,
    turnId: string | null,
    item: CodexThreadItem,
    attach: (mcpApp: AgentJournalMcpApp) => void
  ): void {
    const row = JSON.stringify([threadId, item.id])
    const writer = {}
    keep(rowWriters, row, writer, 4096)
    const request = this.request()
    const ui = isRecord(item.mcpAppUi) ? item.mcpAppUi : {}
    const app = isRecord(item.appContext) ? item.appContext : null
    const resourceUri = readMcpAppResourceUri(
      ui.resourceUri ?? item.mcpAppResourceUri ?? app?.resourceUri
    )
    const { server, tool } = item
    if (
      !request ||
      !resourceUri ||
      item.type !== 'mcpToolCall' ||
      item.status !== 'completed' ||
      typeof server !== 'string' ||
      typeof tool !== 'string'
    ) {
      return
    }
    const hosted = server === 'codex_apps' && item.environmentId == null && app
    const hostedTarget = hostedMcpResourceTarget(item)
    const origin = hosted && app.resourceUri === resourceUri ? { originCallId: item.id } : undefined
    // Codex may reuse an item id in a later turn, for another call.
    const key = codexTurnItemKey(threadId, turnId, item.id)
    let capture = captures.get(key)
    // A stalled server must not pile results up behind it; past this, rows stay plain.
    if (!capture && this.queued < MAX_QUEUED_CAPTURES) {
      this.queued++
      capture = this.queue.then(() =>
        codexMcpTool(request, threadId, server, tool)
          .catch(() => null)
          .then((definition) =>
            captureMcpAppSnapshot(
              {
                server,
                tool,
                resourceUri,
                ...(hostedTarget ? { hostedTarget } : {}),
                ...(definition ? { toolDefinition: definition } : {}),
                input: item.arguments,
                result: readMcpAppToolResult(item.result)
              },
              (name, uri) => readResource(request, threadId, name, uri, origin)
            )
          )
      )
      this.queue = capture.catch(() => null).finally(() => this.queued--)
      keep(captures, key, capture, 256)
    }
    void capture
      ?.then((mcpApp) => mcpApp && rowWriters.get(row) === writer && attach(mcpApp))
      .catch(() => {})
  }
}

function liveThread(
  sessions: ReadonlyMap<string, CodexSession>,
  sessionId: string
): { request: CodexMcpRequest; threadId: string; connection: CodexAppServerConnection } {
  const session = sessions.get(sessionId)
  if (!session || session.ended || session.connection.closed || !session.threadId) {
    throw new Error('Codex is not running in this chat. Send a message to start it again.')
  }
  const { connection } = session
  return {
    connection,
    request: (method, params, options) => connection.request(method, params, options),
    threadId: session.threadId
  }
}

/** An app reaches only its own server, through the app-server that ran its tool. */
export function createCodexMcpApps(
  sessions: ReadonlyMap<string, CodexSession>
): StructuredAgentSessionMcpApps {
  return {
    readResourceLink: (sessionId, id) => {
      const { connection, threadId } = liveThread(sessions, sessionId)
      return readCodexResourceLink(connection, threadId, id)
    },
    callTool: async (sessionId, call) => {
      const { request, threadId } = liveThread(sessions, sessionId)
      const definition = await codexMcpTool(request, threadId, call.server, call.tool)
      if (!definition || !mcpAppToolCallableByApp(definition._meta)) {
        throw new Error(`The app cannot call ${call.tool}.`)
      }
      const annotations = isRecord(definition.annotations) ? definition.annotations : {}
      if (annotations.readOnlyHint !== true && !call.confirmed) {
        // The tool's real name: a server-supplied title could make a destructive tool look harmless.
        throw new McpAppConfirmationRequired(call.tool)
      }
      const reply = await request(
        'mcpServer/tool/call',
        { threadId, server: call.server, tool: call.tool, arguments: call.arguments },
        { timeoutMs: CODEX_MCP_APP_CALL_TIMEOUT_MS }
      )
      const result = readMcpAppToolResult(reply)
      if (!result) {
        throw new Error(`${call.tool} returned no result.`)
      }
      return result
    },
    readResource: async (sessionId, read) => {
      const { request, threadId } = liveThread(sessions, sessionId)
      return readResource(
        request,
        threadId,
        read.server,
        read.uri,
        read.hostedTarget ? { target: read.hostedTarget } : undefined
      )
    }
  }
}
