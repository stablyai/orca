// Codex reports an MCP App on its tool-call item; the app's document and calls go through its app-server.

import { createHash } from 'node:crypto'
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
import {
  captureMcpAppSnapshot,
  readMcpAppToolOrigin
} from '../../../native-chat/mcp-apps/mcp-app-snapshot'
import type { AgentJournalMcpApp } from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { McpAppConfirmationRequired } from '../../../native-chat/mcp-apps/mcp-app-confirmation'
import type { StructuredAgentSessionMcpApps } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { codexTurnItemKey, type CodexThreadItem } from '../items/codex-thread-item-identity'
import { CODEX_MCP_RPC_TIMEOUT_MS } from '../session-lifecycle/codex-mcp-server-status'
import { isCodexSessionAuthRetired } from '../launch/codex-auth-retirement'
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
type Connection = Pick<CodexSession['connection'], 'closed' | 'request'>
const listings = new Map<
  string,
  { at: number; connection: WeakRef<Connection>; tools: Promise<Record<string, unknown>> }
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

function codexMcpTools(
  connection: Connection,
  threadId: string,
  server: string,
  refresh = false
): Promise<Record<string, unknown>> {
  const key = `${threadId}\u0000${server}`
  const kept = refresh ? undefined : listings.get(key)
  let tools =
    kept?.connection.deref() === connection && Date.now() - kept.at < LISTING_TTL_MS
      ? kept.tools
      : undefined
  if (!tools) {
    tools = connection
      .request(
        'mcpServerStatus/list',
        { threadId, serverName: server, detail: 'toolsAndAuthOnly' },
        { timeoutMs: CODEX_MCP_RPC_TIMEOUT_MS }
      )
      .then((reply) => {
        const entry = (isPlainRecord(reply) && Array.isArray(reply.data) ? reply.data : []).find(
          (candidate) => isPlainRecord(candidate) && candidate.name === server
        )
        return isPlainRecord(entry) && isPlainRecord(entry.tools) ? entry.tools : {}
      })
    keep(listings, key, { at: Date.now(), connection: new WeakRef(connection), tools }, MAX_KEPT)
    // Only this listing: a newer one may have replaced it while it failed.
    tools.catch(() => listings.get(key)?.tools === tools && listings.delete(key))
  }
  return tools
}

async function matchingTool(
  tools: Record<string, unknown>,
  requested: string,
  app: AgentJournalMcpApp
): Promise<string | undefined> {
  const suffix = `.${requested}`
  const candidates = Object.keys(tools).filter(
    (name) => name.length > suffix.length && name.endsWith(suffix)
  )
  if (!candidates.length) {
    return
  }
  const origin = await readMcpAppToolOrigin(app)
  if (!origin || origin.name !== app.tool) {
    return
  }
  let match: string | undefined
  for (const name of candidates) {
    const candidate = tools[name]
    if (
      !isPlainRecord(candidate) ||
      !isPlainRecord(candidate._meta) ||
      candidate._meta.connector_id !== origin.connector_id ||
      candidate._meta.link_id !== origin.link_id
    ) {
      continue
    }
    // Hidden tools count towards ambiguity, even though the app cannot call them.
    if (match || candidate.name !== name) {
      return
    }
    match = name
  }
  return match
}

function readResource(connection: Connection, threadId: string, server: string, uri: string) {
  return connection.request(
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
  constructor(private readonly connection: () => Connection | null | undefined) {}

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
    const connection = this.connection()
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
    if (!connection || connection.closed || !resourceUri || item.status !== 'completed') {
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
        codexMcpTools(connection, threadId, server)
          .then((tools) => (Object.hasOwn(tools, tool) ? tools[tool] : undefined))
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
              (name, uri) => readResource(connection, threadId, name, uri)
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

function liveThread(sessions: ReadonlyMap<string, CodexSession>, sessionId: string): CodexSession {
  const session = sessions.get(sessionId)
  if (!session || session.ended || session.connection.closed || !session.threadId) {
    throw new Error('Codex is not running in this chat. Send a message to start it again.')
  }
  return session
}

/** An app reaches only its own server, through the app-server that ran its tool. */
export function createCodexMcpApps(
  sessions: ReadonlyMap<string, CodexSession>
): StructuredAgentSessionMcpApps {
  return {
    callTool: async (sessionId, call) => {
      const session = liveThread(sessions, sessionId)
      const { connection, threadId } = session
      const { server, tool: requested, source, confirmed } = call
      const approvedTarget = typeof confirmed === 'object' ? confirmed.target : undefined
      const tools = await codexMcpTools(connection, threadId, server, !!confirmed)
      const tool = Object.hasOwn(tools, requested)
        ? requested
        : source && (await matchingTool(tools, requested, source.app))
      const definition = tool && tools[tool]
      if (!tool || !isPlainRecord(definition) || !mcpAppToolCallableByApp(definition._meta)) {
        throw new Error(`The app cannot call ${requested}.`)
      }
      const annotations = isPlainRecord(definition.annotations) ? definition.annotations : {}
      const needsApproval = annotations.readOnlyHint !== true
      let target: string | undefined
      if (tool !== requested) {
        if (
          liveThread(sessions, sessionId) !== session ||
          session.threadId !== threadId ||
          session.connection !== connection ||
          isCodexSessionAuthRetired(session)
        ) {
          throw new Error('The app connection changed. Repeat the action to try again.')
        }
        if (needsApproval || confirmed) {
          if (!source?.confirmationOwner || !isPlainRecord(definition._meta)) {
            throw new Error('This client cannot confirm a shortened tool name.')
          }
          // Re-resolve after the dialog. Bind the retry without keeping unanswered prompts.
          const scope = [
            source,
            sessionId,
            threadId,
            session.codexHome,
            session.account,
            session.auth?.epoch,
            connection.launchAccount,
            definition._meta.connector_id,
            definition._meta.link_id,
            requested,
            tool,
            call.arguments
          ]
          target = createHash('sha256').update(JSON.stringify(scope)).digest('hex')
        }
      }
      if (confirmed && approvedTarget !== target) {
        throw new Error('The app tool changed. Repeat the action to confirm again.')
      }
      if (needsApproval && !confirmed) {
        // The tool's real name: a server-supplied title could make a destructive tool look harmless.
        throw new McpAppConfirmationRequired(tool, target)
      }
      const reply = await connection.request(
        'mcpServer/tool/call',
        { threadId, server, tool, arguments: call.arguments },
        { timeoutMs: CODEX_MCP_APP_CALL_TIMEOUT_MS }
      )
      const result = readMcpAppToolResult(reply)
      if (!result) {
        throw new Error(`${tool} returned no result.`)
      }
      return result
    },
    readResource: async (sessionId, read) => {
      const { connection, threadId } = liveThread(sessions, sessionId)
      return readResource(connection, threadId, read.server, read.uri)
    }
  }
}
