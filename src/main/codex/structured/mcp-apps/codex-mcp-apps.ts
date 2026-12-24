// Codex reports an MCP App on its tool-call item; the app's document and calls go through its app-server.

import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import {
  MCP_APP_MAX_SNAPSHOT_BYTES,
  mcpAppToolCallableByApp,
  readMcpAppResourceUri,
  readMcpAppToolResult
} from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import {
  captureMcpAppSnapshot,
  availableMcpApp
} from '../../../native-chat/mcp-apps/mcp-app-snapshot'
import type { AgentJournalMcpApp } from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { McpAppConfirmationRequired } from '../../../native-chat/mcp-apps/mcp-app-confirmation'
import type { StructuredAgentSessionMcpApps } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { codexTurnItemKey, type CodexThreadItem } from '../items/codex-thread-item-identity'
import {
  CODEX_MCP_RPC_TIMEOUT_MS,
  type CodexMcpRequest
} from '../session-lifecycle/codex-mcp-server-status'
import type {
  JournalRetainedOutput,
  JournalStepOutcome
} from '../../../native-chat/agent-session-journal/writing/journal-writer-step'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

// Codex asks no one before an app-server tool call; the person may take a while to confirm.
const CODEX_MCP_APP_CALL_TIMEOUT_MS = 5 * 60_000

// An app calling tools in a loop reads its server's listing once in this window, not per call.
const LISTING_TTL_MS = 30_000
const MAX_KEPT = 64
const MAX_QUEUED_CAPTURES = 4
const MAX_ROW_WRITERS = 4096
const fileChecks = new PrioritySemaphore(MAX_QUEUED_CAPTURES)
const listings = new Map<string, { at: number; tools: Promise<Record<string, unknown>> }>()
// Captures already made or under way, by item: a resumed thread replays items it sent before.
type Capture = AgentJournalMcpApp | Promise<AgentJournalMcpApp | null>
const captures = new Map<string, Capture | string>()
function cachedCapture(key: string, uri: string) {
  const prior = captures.get(key)
  return typeof prior !== 'string' ? prior : prior === uri ? Promise.resolve(null) : undefined
}
// The completion that last wrote each row: Codex reuses an item id, and so its row, in a later turn.
const rowWriters = new Map<string, { live: object }>()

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

export function appResourceUri(item: CodexThreadItem) {
  const ui = isPlainRecord(item.mcpAppUi) ? item.mcpAppUi : {}
  return readMcpAppResourceUri(ui.resourceUri ?? item.mcpAppResourceUri)
}

/** Snapshots the app a completed MCP tool call rendered; any failure leaves the plain tool row. */
export class CodexMcpAppCapture {
  // One capture at a time, so a burst of results holds one document in memory, not one each.
  private queue: Promise<unknown> = Promise.resolve()
  private queued = 0
  private pendingBytes = 0
  private pending = 0

  constructor(private readonly request: () => CodexMcpRequest | null) {}

  /** A newer live write can arrive before the journal acknowledges the snapshot. */
  afterSnapshot(
    threadId: string,
    turnId: string,
    item: CodexThreadItem,
    bytes: number,
    attach: (app: AgentJournalMcpApp, output?: JournalRetainedOutput) => void
  ) {
    const uri = appResourceUri(item)
    if (item.type !== 'mcpToolCall' || item.status !== 'completed') {
      return undefined
    }
    const key = codexTurnItemKey(threadId, turnId, item.id)
    const invalidate = ({ retainedOutput }: JournalStepOutcome) =>
      retainedOutput?.refresh && captures.get(key) !== uri && captures.delete(key)
    if (!uri || this.pendingBytes + bytes > 2 * MCP_APP_MAX_SNAPSHOT_BYTES * MAX_QUEUED_CAPTURES) {
      return invalidate
    }
    this.pendingBytes += bytes
    // Keep four raw results as before. Later calls can still use a result the replay owns.
    const held = this.pending++ < MAX_QUEUED_CAPTURES ? item : new WeakRef(item)
    const { server, tool } = item
    const row = JSON.stringify([threadId, item.id])
    const previous = rowWriters.get(row) ?? { live: {} }
    keep(rowWriters, row, previous, MAX_ROW_WRITERS)
    const recover = async (result: JournalStepOutcome) => {
      if (
        rowWriters.get(row)?.live !== previous.live ||
        (result.kind === 'dropped' && result.reason !== 'item-settled')
      ) {
        return
      }
      const output = result.retainedOutput
      const app = output?.app
      const matches = (value: AgentJournalMcpApp) =>
        value.resourceUri === uri && value.server === server && value.tool === tool
      if (app && (!matches(app) || fileChecks.pendingCount >= MAX_ROW_WRITERS)) {
        return
      }
      const writer = { live: previous.live }
      keep(rowWriters, row, writer, MAX_ROW_WRITERS)
      invalidate(result)
      let candidate = cachedCapture(key, uri)
      if (app) {
        const cached = candidate instanceof Promise ? undefined : candidate
        const release = await fileChecks.acquire(0)
        const available = await availableMcpApp(app, cached).finally(release)
        if (available === app || rowWriters.get(row) !== writer) {
          return
        }
        if (!available && cached && captures.get(key) === cached) {
          captures.delete(key)
        }
        candidate = available ?? cachedCapture(key, uri)
      }
      if (candidate) {
        const ready = await candidate
        if (ready && matches(ready) && rowWriters.get(row) === writer) {
          attach(ready, output)
        }
        return
      }
      const raw = held instanceof WeakRef ? held.deref() : held
      return raw && this.observe(threadId, turnId, raw, (ready) => attach(ready, output), true)
    }
    return (result: JournalStepOutcome) => {
      void recover(result)
        .catch(() => {})
        .finally(() => {
          this.pendingBytes -= bytes
          this.pending--
        })
    }
  }

  /** Attach only if no later writer has claimed this row. */
  observe(
    threadId: string,
    turnId: string | null,
    item: CodexThreadItem,
    attach: (mcpApp: AgentJournalMcpApp) => void,
    snapshot = false
  ): Promise<void> | undefined {
    const row = JSON.stringify([threadId, item.id])
    // A sibling snapshot can still claim this row until a newer live write arrives.
    const writer = { live: snapshot ? (rowWriters.get(row)?.live ?? {}) : {} }
    keep(rowWriters, row, writer, MAX_ROW_WRITERS)
    const request = this.request()
    const resourceUri = appResourceUri(item)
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
    // Codex may reuse an item id in a later turn, for another call.
    const key = codexTurnItemKey(threadId, turnId, item.id)
    const cached = cachedCapture(key, resourceUri)
    let capture = cached && Promise.resolve(cached)
    // A stalled server must not pile results up behind it; past this, rows stay plain.
    if (!capture && this.queued < MAX_QUEUED_CAPTURES) {
      this.queued++
      const { arguments: input, result } = item
      capture = this.queue.then(() =>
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
          )
      )
      const remember = (app?: AgentJournalMcpApp | null) => {
        this.queued--
        if (captures.get(key) !== capture) {
          return
        }
        if (app === undefined) {
          captures.delete(key)
        } else {
          captures.set(key, app ?? resourceUri)
        }
      }
      this.queue = capture.then(remember, () => remember())
      keep(captures, key, capture, 256)
    }
    return capture
      ?.then((mcpApp) => {
        if (mcpApp && rowWriters.get(row) === writer) {
          attach(mcpApp)
        }
      })
      .catch(() => {})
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
