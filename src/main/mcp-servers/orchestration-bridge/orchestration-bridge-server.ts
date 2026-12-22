// The loopback MCP endpoint a granted Codex thread calls: Streamable HTTP with JSON answers only.
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { z } from 'zod'
import { header, readBody, RelayRefusal } from '../../bots/tool-relay/bot-tool-relay-requests'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type {
  OrchestrationBridgeGrant,
  OrchestrationBridgeGrants
} from './orchestration-bridge-grants'
import { ORCHESTRATION_BRIDGE_SERVER_NAME } from './orchestration-bridge-name'
import { BridgeRefusal, orchestrationBridgeTools } from './orchestration-bridge-schemas'

const MAX_REQUEST_BYTES = 32 * 1024
const MAX_MCP_SESSIONS_PER_GRANT = 8
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26']
const MCP_PATH = /^\/orchestration-bridge\/([A-Za-z0-9_-]{22})\/mcp$/

const RpcId = lazyZodSchema(() => z.union([z.string(), z.number()]))
const RpcMessage = lazyZodSchema(() =>
  z.object({
    jsonrpc: z.literal('2.0'),
    id: RpcId.optional(),
    method: z.string(),
    params: z.record(z.string(), z.unknown()).optional()
  })
)
const ToolCall = lazyZodSchema(() =>
  z.object({ name: z.string(), arguments: z.unknown().optional() })
)

type McpSession = { grantId: string; calls: Map<string | number, AbortController> }

export type BridgeToolCall = (
  grant: OrchestrationBridgeGrant,
  tool: string,
  input: unknown,
  signal: AbortSignal
) => Promise<unknown>

export class OrchestrationBridgeServer {
  private listening: Promise<{ server: Server; origin: string }> | null = null
  private closed = false
  private readonly sessions = new Map<string, McpSession>()

  constructor(
    private readonly deps: {
      grants: OrchestrationBridgeGrants
      callTool: BridgeToolCall
      /** Reads the switch now, revoking every grant when it is off. */
      enabled: () => Promise<boolean>
    }
  ) {}

  async urlFor(grantId: string): Promise<string> {
    return `${(await this.listen()).origin}/orchestration-bridge/${grantId}/mcp`
  }

  endSessionsOf(grantId: string): void {
    for (const [id, session] of this.sessions) {
      if (session.grantId === grantId) {
        this.endSession(id)
      }
    }
  }

  async close(): Promise<void> {
    this.closed = true
    const listening = this.listening
    this.listening = null
    const server = (await listening?.catch(() => null))?.server
    if (server) {
      server.closeAllConnections()
      await new Promise<void>((done) => server.close(() => done()))
    }
  }

  async listen(): Promise<{ server: Server; origin: string }> {
    if (this.closed) {
      throw new Error('The orchestration bridge is closed')
    }
    this.listening ??= new Promise((resolve, reject) => {
      const server = createServer((req, res) => void this.answer(req, res))
      server.headersTimeout = 10_000
      server.once('error', (error) => {
        this.listening = null
        reject(error)
      })
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (typeof address !== 'object' || address === null) {
          reject(new Error('The orchestration bridge has no port'))
          return
        }
        server.unref()
        resolve({ server, origin: `http://127.0.0.1:${address.port}` })
      })
    })
    return await this.listening
  }

  private async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      await this.handle(req, res)
    } catch (error) {
      const status = error instanceof RelayRefusal ? error.status : 500
      // A refused body may still be arriving; the connection can't be reused.
      send(res, status, { error: status === 500 ? 'internal error' : messageOf(error) }, true)
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (header(req, 'host') !== `127.0.0.1:${req.socket.localPort}`) {
      throw new RelayRefusal(403, 'Wrong host.')
    }
    // Codex sends no Origin; a web page always does.
    if (req.headers.origin !== undefined) {
      throw new RelayRefusal(403, 'Browsers may not call this.')
    }
    const grant = await this.authenticate(req)
    if (req.method === 'DELETE') {
      this.endSession(this.sessionOf(req, grant).id)
      res.writeHead(204).end()
      return
    }
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST, DELETE')
      throw new RelayRefusal(405, 'Only POST and DELETE are served.')
    }
    if (!/^application\/json\b/i.test(header(req, 'content-type') ?? '')) {
      throw new RelayRefusal(415, 'Send JSON.')
    }
    const message = RpcMessage.safeParse(parseJson(await readBody(req, MAX_REQUEST_BYTES)))
    if (!message.success) {
      send(res, 400, rpcError(null, -32600, 'Invalid request'))
      return
    }
    // The body took time to arrive, and the grant may have ended meanwhile.
    if (grant.revoked) {
      throw new RelayRefusal(401, 'Not authorized.')
    }
    await this.answerRpc(req, res, grant, message.data)
  }

  private async authenticate(req: IncomingMessage): Promise<OrchestrationBridgeGrant> {
    const grantId = MCP_PATH.exec(req.url ?? '')?.[1]
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header(req, 'authorization') ?? '')?.[1]
    const grant =
      (await this.deps.enabled()) && grantId && token
        ? this.deps.grants.authenticate(grantId, token)
        : null
    if (!grant) {
      throw new RelayRefusal(401, 'Not authorized.')
    }
    return grant
  }

  private async answerRpc(
    req: IncomingMessage,
    res: ServerResponse,
    grant: OrchestrationBridgeGrant,
    { id, method, params = {} }: z.infer<typeof RpcMessage>
  ): Promise<void> {
    if (method === 'initialize' && id !== undefined) {
      res.setHeader('mcp-session-id', this.startSession(grant))
      const asked = PROTOCOL_VERSIONS.find((version) => version === params.protocolVersion)
      send(res, 200, {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: asked ?? PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: ORCHESTRATION_BRIDGE_SERVER_NAME, version: '1' }
        }
      })
      return
    }
    const { session } = this.sessionOf(req, grant)
    if (id === undefined) {
      const cancelled = RpcId.safeParse(params.requestId)
      if (method === 'notifications/cancelled' && cancelled.success) {
        session.calls.get(cancelled.data)?.abort()
      }
      res.writeHead(202).end()
      return
    }
    switch (method) {
      case 'ping':
        send(res, 200, { jsonrpc: '2.0', id, result: {} })
        return
      case 'tools/list':
        send(res, 200, { jsonrpc: '2.0', id, result: { tools: orchestrationBridgeTools() } })
        return
      case 'tools/call':
        await this.answerToolCall(res, grant, session, id, params)
        return
      default:
        send(res, 200, rpcError(id, -32601, 'Method not found'))
    }
  }

  private async answerToolCall(
    res: ServerResponse,
    grant: OrchestrationBridgeGrant,
    session: McpSession,
    id: string | number,
    params: Record<string, unknown>
  ): Promise<void> {
    const call = ToolCall.safeParse(params)
    if (!call.success || session.calls.has(id)) {
      send(res, 200, rpcError(id, -32602, 'Invalid params'))
      return
    }
    const abort = new AbortController()
    session.calls.set(id, abort)
    res.once('close', () => abort.abort())
    try {
      const result = await this.deps.callTool(
        grant,
        call.data.name,
        call.data.arguments ?? {},
        abort.signal
      )
      send(res, 200, { jsonrpc: '2.0', id, result: toolResult(JSON.stringify(result), false) })
    } catch (error) {
      const text =
        error instanceof BridgeRefusal
          ? `${error.code}: ${error.message}`
          : 'internal_error: Orca could not do that.'
      send(res, 200, { jsonrpc: '2.0', id, result: toolResult(text, true) })
    } finally {
      session.calls.delete(id)
    }
  }

  private startSession(grant: OrchestrationBridgeGrant): string {
    const own = [...this.sessions].filter(([, session]) => session.grantId === grant.id)
    if (own.length >= MAX_MCP_SESSIONS_PER_GRANT) {
      this.endSession(own[0]![0])
    }
    const id = randomUUID()
    this.sessions.set(id, { grantId: grant.id, calls: new Map() })
    return id
  }

  private sessionOf(
    req: IncomingMessage,
    grant: OrchestrationBridgeGrant
  ): { id: string; session: McpSession } {
    const id = header(req, 'mcp-session-id')
    const session = id === undefined ? undefined : this.sessions.get(id)
    if (id === undefined || session?.grantId !== grant.id) {
      // 404 tells an MCP client to initialize again.
      throw new RelayRefusal(id === undefined ? 400 : 404, 'No such MCP session.')
    }
    return { id, session }
  }

  private endSession(id: string): void {
    const session = this.sessions.get(id)
    this.sessions.delete(id)
    session?.calls.forEach((call) => call.abort())
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : 'refused')

const toolResult = (text: string, isError: boolean) => ({
  content: [{ type: 'text', text }],
  isError
})

const rpcError = (id: string | number | null, code: number, message: string) => ({
  jsonrpc: '2.0',
  id,
  error: { code, message }
})

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    return undefined
  }
}

function send(res: ServerResponse, status: number, body: unknown, close = false): void {
  if (res.destroyed || res.headersSent) {
    return
  }
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    ...(close ? { connection: 'close' } : {})
  })
  res.end(JSON.stringify(body))
}
