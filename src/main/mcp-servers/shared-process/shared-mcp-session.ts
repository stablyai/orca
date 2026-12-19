// Per-agent Streamable HTTP session lifecycle for a shared MCP child process: opening the session,
// tracking in-flight HTTP request aborts on disconnect, idle expiration, and over-cap eviction.
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js'
import type {
  InitializeResult,
  JSONRPCRequest,
  LoggingLevel,
  Notification,
  Request,
  Result
} from '@modelcontextprotocol/sdk/types.js'
import { cut } from './shared-mcp-http-answers'
import { abortAll, agentSessionPeer, jsonRpcRequestIds, type McpPeer } from './shared-mcp-peer'
import { normalizeMcpToolsListResultAsync } from '../../../shared/mcp-servers/mcp-antigravity-schema'
import { toolsListRequestIds } from '../../../shared/mcp-servers/mcp-tools-list-jsonrpc'

/** An agent that keeps no event stream open counts as gone after this long without a request. */
const SESSION_IDLE_MS = 15 * 60_000
/** An agent whose event stream closed (it exited) counts as gone unless it reopens one by then. */
const STREAM_GONE_MS = 30_000
const MAX_SESSIONS = 256

// A batched POST stays open after some of its requests have already been answered.
class AgentSessionTransport extends StreamableHTTPServerTransport {
  readonly pending = new Set<string | number>()

  override send(...args: Parameters<StreamableHTTPServerTransport['send']>): Promise<void> {
    const [message] = args
    if (!('method' in message) && message.id !== undefined && !this.pending.delete(message.id)) {
      return Promise.resolve()
    }
    return super.send(...args)
  }

  override closeSSEStream(id: string | number): void {
    this.pending.delete(id)
    super.closeSSEStream(id)
  }
}

export type AgentSession = {
  server: McpPeer
  wants: (level: LoggingLevel) => boolean
  logLevel: () => LoggingLevel | null
  transport: AgentSessionTransport
  requestAborts: Map<string | number, AbortController>
  normalizeRequestIds: Set<string | number>
  open: number
  streamed: boolean
  expiry: NodeJS.Timeout | undefined
}

export async function openAgentSession(
  child: InitializeResult,
  callbacks: {
    onInitialized: (id: string, session: AgentSession) => void
    onSetLevel: () => Promise<void>
    onRequest: (
      session: AgentSession,
      request: JSONRPCRequest,
      extra: RequestHandlerExtra<Request, Notification>
    ) => Promise<Result>
    onClose: (session: AgentSession) => void
  }
): Promise<AgentSession> {
  const { peer: server, wants, level } = agentSessionPeer(child, callbacks.onSetLevel)
  const session: AgentSession = {
    server,
    wants,
    logLevel: level,
    transport: new AgentSessionTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => callbacks.onInitialized(id, session)
    }),
    requestAborts: new Map(),
    normalizeRequestIds: new Set(),
    open: 0,
    streamed: false,
    expiry: undefined
  }
  server.fallbackRequestHandler = async (request, extra) => {
    const result = await callbacks.onRequest(session, request, extra)
    if (request.method !== 'tools/list' || !session.normalizeRequestIds.has(extra.requestId)) {
      return result
    }
    const httpSignal = session.requestAborts.get(extra.requestId)?.signal
    const signal = httpSignal ? AbortSignal.any([extra.signal, httpSignal]) : extra.signal
    return await normalizeMcpToolsListResultAsync(result, signal)
  }
  server.onclose = () => callbacks.onClose(session)
  await server.connect(session.transport)
  return session
}

/** A session with nothing open ends after a while unless its agent comes back. */
export function expireSessionWhenIdle(session: AgentSession, stopped: () => boolean): void {
  if (session.open > 0 || stopped()) {
    return
  }
  clearTimeout(session.expiry)
  session.expiry = setTimeout(
    () => void session.server.close(),
    session.streamed ? STREAM_GONE_MS : SESSION_IDLE_MS
  )
  session.expiry.unref()
}

export async function serveAgentSession(
  session: AgentSession,
  req: IncomingMessage,
  res: ServerResponse,
  body: unknown,
  stopped: () => boolean,
  normalizeForAntigravity = false
): Promise<void> {
  if (cut(res)) {
    // Its agent hung up, or its token was revoked, before Orca got to it.
    expireSessionWhenIdle(session, stopped)
    return
  }
  const requestIds = req.method === 'POST' ? jsonRpcRequestIds(body) : []
  const normalizeIds =
    normalizeForAntigravity && req.method === 'POST' ? toolsListRequestIds(body) : null
  const controllers = requestIds.map((id) => {
    const controller = new AbortController()
    session.requestAborts.set(id, controller)
    session.transport.pending.add(id)
    if (normalizeIds?.has(id)) {
      session.normalizeRequestIds.add(id)
    }
    return [id, controller] as const
  })
  session.open += 1
  clearTimeout(session.expiry)
  if (req.method === 'GET') {
    session.streamed = true
  }
  res.once('close', () => {
    for (const [id, controller] of controllers) {
      if (session.requestAborts.get(id) === controller) {
        session.requestAborts.delete(id)
        session.transport.pending.delete(id)
        session.normalizeRequestIds.delete(id)
      }
      if (!res.writableFinished) {
        controller.abort()
      }
    }
    session.open -= 1
    expireSessionWhenIdle(session, stopped)
  })
  await session.transport.handleRequest(req, res, body)
  // Held until the reply or event stream ends, so the relay counts it as open meanwhile.
  if (!res.writableFinished && !res.destroyed) {
    await once(res, 'close')
  }
}

export function closeAgentSession(session: AgentSession): void {
  clearTimeout(session.expiry)
  // Aborting closes the response streams, so send each terminal error first.
  const replies = Array.from(session.transport.pending, (id) =>
    session.transport.send({
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: 'The shared MCP server stopped.' }
    })
  )
  void Promise.allSettled(replies).then(() => {
    abortAll(session.requestAborts)
    session.normalizeRequestIds.clear()
    return session.server.close()
  })
}

/** Past the cap, the oldest sessions with nothing open end; their agents start over if they come back. */
export function evictIdleSessionsOverCap(sessions: ReadonlyMap<string, AgentSession>): void {
  let excess = sessions.size - MAX_SESSIONS
  for (const session of sessions.values()) {
    if (excess <= 0) {
      return
    }
    if (session.open === 0) {
      excess -= 1
      void session.server.close()
    }
  }
}
