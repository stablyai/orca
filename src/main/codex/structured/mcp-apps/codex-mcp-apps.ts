// Codex reports an MCP App on its tool-call item; the app's document and calls go through its app-server.

import { createHash, randomUUID } from 'node:crypto'
import {
  MCP_APP_MAX_SNAPSHOT_BYTES,
  mcpAppToolCallableByApp,
  readMcpAppResourceUri,
  readMcpAppToolResult
} from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import {
  appCall,
  MAX_QUEUED_CAPTURES,
  cachedDocument,
  keep,
  appFilesAvailable,
  forgetDocument,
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
// Partition the 4,096-key budget so one noisy card cannot evict a different chat.
const MAX_PROMPT_CHATS = 64
const MAX_PROMPTS_PER_CHAT = 64
const CONFIRMATION_TTL_MS = 5 * 60_000
const listings = new Map<
  string,
  { at: number; tools: Promise<Record<string, unknown>>; session?: WeakRef<AppSession> }
>()
// The completion that last wrote each row: Codex reuses an item id, and so its row, in a later turn.
const MAX_ROW_WRITERS = 4096
const rowWriters = new Map<string, { live: object }>()

function cachedWithdrawal(row: string, writer: object, attached: Promise<void | (() => void)>) {
  return async () => {
    const withdraw = await attached
    if (typeof withdraw === 'function' && rowWriters.get(row) === writer) {
      withdraw()
    }
  }
}

async function codexMcpTools(
  request: CodexMcpRequest,
  threadId: string,
  server: string,
  session?: AppSession,
  refresh = false
): Promise<Record<string, unknown>> {
  const key = `${threadId}\u0000${server}`
  const kept = refresh ? undefined : listings.get(key)
  // A captured listing can lack a live owner. Dispatch only reuses this session's catalog.
  let tools =
    kept && (!session || kept.session?.deref() === session) && Date.now() - kept.at < LISTING_TTL_MS
      ? kept.tools
      : undefined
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
    const entry = { at: Date.now(), tools, session: session && new WeakRef(session) }
    keep(listings, key, entry, MAX_KEPT)
    // Only this listing: a newer one may have replaced it while it failed.
    tools.catch(() => listings.get(key)?.tools === tools && listings.delete(key))
  }
  return tools
}

function matchingTool(
  tools: Record<string, unknown>,
  requested: string,
  source: Record<string, unknown> | undefined
): string | undefined {
  const origin = source?._meta
  if (
    !isPlainRecord(origin) ||
    typeof origin.connector_id !== 'string' ||
    !origin.connector_id.trim() ||
    typeof origin.link_id !== 'string' ||
    !origin.link_id.trim()
  ) {
    return
  }
  const suffix = `.${requested}`
  let match: string | undefined
  for (const name of Object.keys(tools)) {
    if (!name.endsWith(suffix)) {
      continue
    }
    const target = tools[name]
    if (
      !isPlainRecord(target) ||
      !isPlainRecord(target._meta) ||
      target._meta.connector_id !== origin.connector_id ||
      target._meta.link_id !== origin.link_id
    ) {
      continue
    }
    // Count hidden candidates too. Visibility cannot disambiguate a name.
    if (match || target.name !== name) {
      return
    }
    match = name
  }
  return match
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
  private readonly queue = new CodexAppQueue()
  private pendingBytes = 0
  private pending = 0
  constructor(private readonly request: () => CodexMcpRequest | null) {}

  /** A newer live write can arrive before the journal acknowledges the snapshot. */
  afterSnapshot(
    threadId: string,
    turnId: string,
    item: CodexThreadItem,
    bytes: number,
    attach: (app: AgentJournalMcpApp, output?: JournalRetainedOutput) => void,
    withdraw: (app: AgentJournalMcpApp, extra: number) => void
  ) {
    const uri = appResourceUri(item)
    if (item.type !== 'mcpToolCall' || item.status !== 'completed') {
      return undefined
    }
    const call = codexTurnItemKey(threadId, turnId, item.id)
    const { server, tool } = item
    const key = JSON.stringify([call, server, tool, uri])
    const invalidate = ({ retainedOutput, kind }: JournalStepOutcome) => {
      const old = retainedOutput?.refresh && retainedOutput.app?.resourceUri
      if (old && old !== uri) {
        forgetDocument(JSON.stringify([call, server, tool, old]))
      }
      if ((retainedOutput?.refresh ?? kind === 'committed') && cachedDocument(key) !== null) {
        forgetDocument(key, retainedOutput?.app ? 'replace' : 'enrich')
      }
    }
    if (!uri || this.pendingBytes + bytes > 2 * MCP_APP_MAX_SNAPSHOT_BYTES * MAX_QUEUED_CAPTURES) {
      return invalidate
    }
    this.pendingBytes += bytes
    // Keep four raw results as before. Later calls can still use a result the replay owns.
    const held = this.pending++ < MAX_QUEUED_CAPTURES ? item : new WeakRef(item)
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
      let output = result.retainedOutput
      const app = output?.refresh && result.kind === 'committed' ? undefined : output?.app
      if (app && (app.resourceUri !== uri || app.server !== server || app.tool !== tool)) {
        return
      }
      const writer = { live: previous.live }
      keep(rowWriters, row, writer, MAX_ROW_WRITERS)
      invalidate(result)
      const cached = cachedDocument(key)
      const check = fileChecks.pendingCount < MAX_ROW_WRITERS
      const available = check && app && (await appFilesAvailable(app))
      if (!check || (available && !output?.refresh)) {
        return
      }
      if (cached && (await appFilesAvailable(cached))) {
        if (rowWriters.get(row) === writer) {
          attach(cached, output)
        }
        return
      }
      if (cached && cachedDocument(key) === cached) {
        forgetDocument(key)
      }
      if (rowWriters.get(row) !== writer) {
        return
      }
      if (app && output && !available) {
        withdraw(app, output.bytes)
        output = { ...output, revision: output.revision + 1 }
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
    attach: (mcpApp: AgentJournalMcpApp) => void | (() => void),
    snapshot = false,
    repair = false
  ): Promise<void> | undefined {
    const row = JSON.stringify([threadId, item.id])
    // A sibling snapshot can still claim this row until a newer live write arrives.
    const writer = { live: snapshot ? (rowWriters.get(row)?.live ?? {}) : {} }
    keep(rowWriters, row, writer, MAX_ROW_WRITERS)
    const request = this.request()
    const resourceUri = appResourceUri(item)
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
          return this.observe(threadId, turnId, item, attach, snapshot, true)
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
        codexMcpTools(request, threadId, server)
          .then((tools) => tools[tool])
          .catch(() => null)
          .then((definition) =>
            captureMcpAppSnapshot(
              {
                server,
                tool,
                resourceUri,
                ...(isPlainRecord(definition) ? { toolDefinition: definition } : {}),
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

type AppSession = Pick<CodexSession, 'threadId' | 'ended' | 'codexHome' | 'auth' | 'account'> & {
  connection: Pick<CodexSession['connection'], 'closed' | 'request'>
}

type PendingPrompt = { scope: string; expires: number }

function expiredConfirmation(): Error {
  return new Error('This tool confirmation expired. Repeat the action to confirm again.')
}

function liveThread(
  sessions: ReadonlyMap<string, AppSession>,
  sessionId: string
): { session: AppSession; request: CodexMcpRequest; threadId: string } {
  const session = sessions.get(sessionId)
  if (!session || session.ended || session.connection.closed || !session.threadId) {
    throw new Error('Codex is not running in this chat. Send a message to start it again.')
  }
  const { connection } = session
  return {
    session,
    request: (method, params, options) => connection.request(method, params, options),
    threadId: session.threadId
  }
}

/** An app reaches only its own server, through the app-server that ran its tool. */
export function createCodexMcpApps(
  sessions: ReadonlyMap<string, AppSession>
): StructuredAgentSessionMcpApps {
  const chats = new Map<string, Map<string, PendingPrompt>>()
  return {
    callTool: async (sessionId, call, readSourceTool) => {
      const { session, request, threadId } = liveThread(sessions, sessionId)
      const { confirmationId, tool: requested } = call
      let pending: PendingPrompt | undefined
      if (confirmationId !== undefined) {
        const prompts = chats.get(sessionId)
        pending = prompts?.get(confirmationId)
        // Consume before awaiting anything, including a catalog refresh that may fail.
        prompts?.delete(confirmationId)
        if (prompts?.size === 0) {
          chats.delete(sessionId)
        }
        if (!call.confirmed || !pending || pending.expires <= Date.now()) {
          throw expiredConfirmation()
        }
      }
      const tools = await codexMcpTools(request, threadId, call.server, session, !!pending)
      const tool = Object.hasOwn(tools, requested)
        ? requested
        : matchingTool(tools, requested, await readSourceTool?.())
      const definition = tool && tools[tool]
      if (!tool || !isPlainRecord(definition) || !mcpAppToolCallableByApp(definition._meta)) {
        throw new Error(`The app cannot call ${call.tool}.`)
      }
      const annotations = isPlainRecord(definition.annotations) ? definition.annotations : {}
      const needsApproval = annotations.readOnlyHint !== true
      if (tool === requested) {
        if (pending) {
          throw expiredConfirmation()
        }
        if (needsApproval && !call.confirmed) {
          throw new McpAppConfirmationRequired(tool)
        }
      } else if (needsApproval || call.confirmed) {
        if (!call.supportsAliasConfirmation) {
          throw new Error('This client cannot confirm a shortened tool name.')
        }
        const meta = definition._meta
        if (
          sessions.get(sessionId) !== session ||
          session.threadId !== threadId ||
          session.auth?.retired ||
          !isPlainRecord(meta)
        ) {
          throw expiredConfirmation()
        }
        // Only retain a digest of the request and the connection matched against the saved row.
        const context = [
          sessionId,
          threadId,
          session.codexHome,
          session.account,
          session.auth?.epoch,
          call.itemId,
          call.server,
          requested,
          tool,
          call.arguments,
          meta.connector_id,
          meta.link_id
        ]
        const scope = createHash('sha256').update(JSON.stringify(context)).digest('hex')
        if (!call.confirmed) {
          const id = randomUUID()
          const entries = chats.get(sessionId) ?? new Map<string, PendingPrompt>()
          const expires = Date.now() + CONFIRMATION_TTL_MS
          keep(entries, id, { scope, expires }, MAX_PROMPTS_PER_CHAT)
          keep(chats, sessionId, entries, MAX_PROMPT_CHATS)
          throw new McpAppConfirmationRequired(tool, id)
        }
        if (!pending || pending.scope !== scope || pending.expires <= Date.now()) {
          throw expiredConfirmation()
        }
      }
      const reply = await request(
        'mcpServer/tool/call',
        { threadId, server: call.server, tool, arguments: call.arguments },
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
