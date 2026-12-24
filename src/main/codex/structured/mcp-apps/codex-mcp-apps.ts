// Codex reports an MCP App on its tool-call item; the app's document and calls go through its app-server.

import {
  mcpAppToolCallableByApp,
  readMcpAppResourceUri,
  readMcpAppToolResult
} from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import {
  appCall,
  cachedDocument,
  keep,
  recheckCachedApp,
  fileChecks,
  CodexAppQueue
} from './codex-mcp-app-cache'
import { captureMcpAppSnapshot } from '../../../native-chat/mcp-apps/mcp-app-snapshot'
import type { AgentJournalMcpApp } from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { McpAppConfirmationRequired } from '../../../native-chat/mcp-apps/mcp-app-confirmation'
import type { StructuredAgentSessionMcpApps } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { codexTurnItemKey, type CodexThreadItem } from '../items/codex-thread-item-identity'
import {
  CODEX_MCP_RPC_TIMEOUT_MS,
  type CodexMcpRequest
} from '../session-lifecycle/codex-mcp-server-status'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

// Codex asks no one before an app-server tool call; the person may take a while to confirm.
const CODEX_MCP_APP_CALL_TIMEOUT_MS = 5 * 60_000

// An app calling tools in a loop reads its server's listing once in this window, not per call.
const LISTING_TTL_MS = 30_000
const MAX_KEPT = 64
const listings = new Map<string, { at: number; tools: Promise<Record<string, unknown>> }>()
// The completion that last wrote each row: Codex reuses an item id, and so its row, in a later turn.
const rowWriters = new Map<string, object>()

function cachedWithdrawal(row: string, writer: object, attached: Promise<void | (() => void)>) {
  return async () => {
    const withdraw = await attached
    if (typeof withdraw === 'function' && rowWriters.get(row) === writer) {
      withdraw()
    }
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
      const entry = (isPlainRecord(reply) && Array.isArray(reply.data) ? reply.data : []).find(
        (candidate) => isPlainRecord(candidate) && candidate.name === server
      )
      return isPlainRecord(entry) && isPlainRecord(entry.tools) ? entry.tools : {}
    })
    keep(listings, key, { at: Date.now(), tools }, MAX_KEPT)
    // Only this listing: a newer one may have replaced it while it failed.
    tools.catch(() => listings.get(key)?.tools === tools && listings.delete(key))
  }
  const definition = (await tools)[tool]
  return isPlainRecord(definition) ? definition : null
}

function readResource(request: CodexMcpRequest, threadId: string, server: string, uri: string) {
  return request(
    'mcpServer/resource/read',
    { threadId, server, uri },
    { timeoutMs: CODEX_MCP_RPC_TIMEOUT_MS }
  )
}

/** Snapshots the app a completed MCP tool call rendered; any failure leaves the plain tool row. */
export class CodexMcpAppCapture {
  private readonly queue = new CodexAppQueue()
  constructor(private readonly request: () => CodexMcpRequest | null) {}

  /** Called for each live write of an item's row; a completed MCP App call captures its app, and
   *  `attach` adds it to the row unless a later write has claimed that row since. */
  observe(
    threadId: string,
    turnId: string | null,
    item: CodexThreadItem,
    attach: (mcpApp: AgentJournalMcpApp) => void | (() => void),
    repair = false
  ): Promise<void> | undefined {
    const row = JSON.stringify([threadId, item.id])
    const writer = {}
    keep(rowWriters, row, writer, 4096)
    const request = this.request()
    const ui = isPlainRecord(item.mcpAppUi) ? item.mcpAppUi : {}
    const resourceUri = readMcpAppResourceUri(ui.resourceUri ?? item.mcpAppResourceUri)
    const { server, tool } = item
    if (item.type !== 'mcpToolCall' || typeof server !== 'string' || typeof tool !== 'string') {
      this.queue.cancel(row)
      return
    }
    // Codex may reuse an item id in a later turn, for another call.
    const key = codexTurnItemKey(threadId, turnId, item.id)
    const owner = appCall(key, server, tool)
    // A resource can change, but the same call cannot acquire another server or tool.
    if (!owner) {
      return
    }
    if (!request || !resourceUri || item.status !== 'completed') {
      this.queue.cancel(row)
      return
    }
    const resource = JSON.stringify([key, server, tool, resourceUri])
    this.queue.cancel(row, resource)
    const cached = cachedDocument(resource)
    if (cached !== undefined) {
      if (!cached) {
        return
      }
      // Keep the app in the same publication as the replayed call while checking its files.
      const attached = Promise.resolve()
        .then(() => {
          if (rowWriters.get(row) === writer) {
            return attach(cached)
          }
        })
        .catch(() => {})
      const withdraw = cachedWithdrawal(row, writer, attached)
      if (fileChecks.pendingCount) {
        return recheckCachedApp(resource, cached, withdraw)
      }
      return recheckCachedApp(resource, cached, async () => {
        await withdraw()
        // New captures take priority. A replay can retry the missing document.
        if (rowWriters.get(row) === writer && !this.queue.busy) {
          return this.observe(threadId, turnId, item, attach, true)
        }
        return undefined
      })
    }
    const { arguments: input, result } = item
    return this.queue.add(
      row,
      owner,
      resource,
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
                input,
                result: readMcpAppToolResult(result)
              },
              (name, uri) => readResource(request, threadId, name, uri)
            )
          ),
      (app) => {
        if (rowWriters.get(row) === writer) {
          attach(app)
        }
      },
      () => rowWriters.get(row) === writer,
      repair
    )
  }
}

function liveThread(
  sessions: ReadonlyMap<string, CodexSession>,
  sessionId: string
): { request: CodexMcpRequest; threadId: string } {
  const session = sessions.get(sessionId)
  if (!session || session.ended || session.connection.closed || !session.threadId) {
    throw new Error('Codex is not running in this chat. Send a message to start it again.')
  }
  const { connection } = session
  return {
    request: (method, params, options) => connection.request(method, params, options),
    threadId: session.threadId
  }
}

/** An app reaches only its own server, through the app-server that ran its tool. */
export function createCodexMcpApps(
  sessions: ReadonlyMap<string, CodexSession>
): StructuredAgentSessionMcpApps {
  return {
    callTool: async (sessionId, call) => {
      const { request, threadId } = liveThread(sessions, sessionId)
      const definition = await codexMcpTool(request, threadId, call.server, call.tool)
      if (!definition || !mcpAppToolCallableByApp(definition._meta)) {
        throw new Error(`The app cannot call ${call.tool}.`)
      }
      const annotations = isPlainRecord(definition.annotations) ? definition.annotations : {}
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
      return readResource(request, threadId, read.server, read.uri)
    }
  }
}
