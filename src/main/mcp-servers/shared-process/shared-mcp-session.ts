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
import { normalizeGeminiToolsListResult } from '../../../shared/mcp/mcp-tool-schema-normalization'
import { hasGeminiSchemaQuery } from '../../bots/tool-relay/bot-tool-relay-grants'
import { cut } from './shared-mcp-http-answers'
import { abortAll, agentSessionPeer, jsonRpcRequestIds, type McpPeer } from './shared-mcp-peer'

/** An agent that keeps no event stream open counts as gone after this long without a request. */
const SESSION_IDLE_MS = 15 * 60_000
/** An agent whose event stream closed (it exited) counts as gone unless it reopens one by then. */
const STREAM_GONE_MS = 30_000
const MAX_SESSIONS = 256

export type AgentSession = {
  server: McpPeer
  wants: (level: LoggingLevel) => boolean
  logLevel: () => LoggingLevel | null
  transport: StreamableHTTPServerTransport
  requestAborts: Map<string | number, AbortController>
  open: number
  streamed: boolean
  expiry: NodeJS.Timeout | undefined
  normalizeToolSchemas: boolean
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
  },
  normalizeToolSchemas = false
): Promise<AgentSession> {
  const { peer: server, wants, level } = agentSessionPeer(child, callbacks.onSetLevel)
  const session: AgentSession = {
    server,
    wants,
    logLevel: level,
    transport: new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => callbacks.onInitialized(id, session)
    }),
    requestAborts: new Map(),
    open: 0,
    streamed: false,
    expiry: undefined,
    normalizeToolSchemas
  }
  server.fallbackRequestHandler = async (request, extra) => {
    const result = await callbacks.onRequest(session, request, extra)
    if (!session.normalizeToolSchemas || request.method !== 'tools/list') {
      return result
    }
    const normalized = normalizeGeminiToolsListResult(result)
    return normalized.changed ? { ...result, ...normalized.result } : result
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
  stopped: () => boolean
): Promise<void> {
  if (hasGeminiSchemaQuery(req.url ?? '')) {
    session.normalizeToolSchemas = true
  }
  if (cut(res)) {
    // Its agent hung up, or its token was revoked, before Orca got to it.
    expireSessionWhenIdle(session, stopped)
    return
  }
  const requestIds = req.method === 'POST' ? jsonRpcRequestIds(body) : []
  const controllers = requestIds.map((id) => {
    const controller = new AbortController()
    session.requestAborts.set(id, controller)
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
  abortAll(session.requestAborts)
  void session.server.close()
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
