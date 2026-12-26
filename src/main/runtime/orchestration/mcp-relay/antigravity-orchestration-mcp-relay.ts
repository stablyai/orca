// Loopback HTTP MCP relay giving Antigravity ACP sessions role-scoped, session-bound Orca reporting tools.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcDispatcher } from '../../rpc/dispatcher'
import {
  ANTIGRAVITY_ORCHESTRATION_MCP_PATH,
  antigravityOrchestrationMcpServerName,
  antigravityOrchestrationMcpToolDefinitions,
  type AntigravityOrchestrationMcpGrant,
  type AntigravityOrchestrationMcpRole
} from './antigravity-orchestration-mcp-contract'
import { executeAntigravityOrchestrationMcpTool } from './antigravity-orchestration-mcp-tools'

const MAX_BODY_BYTES = 1024 * 1024
const DEFAULT_PROTOCOL_VERSION = '2025-11-25'

type ActiveGrant = {
  token: string
  tokenBytes: Buffer
  sessionId: string
  role: AntigravityOrchestrationMcpRole
  revoked: boolean
}

class HttpRefusal extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function readBoundedBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let bytes = 0
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > MAX_BODY_BYTES) {
        req.destroy()
        reject(new HttpRefusal(413, 'Request body too large.'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', (error) => reject(error))
  })
}

function bearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    return null
  }
  const token = header.slice(7).trim()
  return token.length > 0 ? token : null
}

function findMatchingGrant(
  grants: ReadonlyMap<string, ActiveGrant>,
  token: string | null
): ActiveGrant | null {
  if (!token) {
    return null
  }
  const provided = Buffer.from(token, 'utf8')
  let matched: ActiveGrant | null = null
  for (const grant of grants.values()) {
    if (
      grant.tokenBytes.length === provided.length &&
      timingSafeEqual(grant.tokenBytes, provided)
    ) {
      matched = grant
    }
  }
  return matched
}

export class AntigravityOrchestrationMcpRelay {
  private server: Server | null = null
  private port = 0
  private listening: Promise<number> | null = null
  private closed = false
  private abortListening: (() => void) | null = null
  private readonly grants = new Map<string, ActiveGrant>()
  private requestCounter = 0

  constructor(
    private readonly runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'>,
    private readonly dispatcher: Pick<RpcDispatcher, 'dispatch'>
  ) {}

  async grantForSession(
    sessionId: string,
    role: AntigravityOrchestrationMcpRole
  ): Promise<AntigravityOrchestrationMcpGrant> {
    if (this.closed) {
      throw new Error('Antigravity orchestration MCP relay is closed.')
    }
    const port = await this.listen()
    if (this.closed) {
      throw new Error('Antigravity orchestration MCP relay is closed.')
    }
    const token = randomBytes(32).toString('hex')
    const tokenBytes = Buffer.from(token, 'utf8')
    const activeGrant: ActiveGrant = {
      token,
      tokenBytes,
      sessionId,
      role,
      revoked: false
    }
    this.grants.set(token, activeGrant)
    const serverName = antigravityOrchestrationMcpServerName(sessionId)
    let released = false
    return {
      serverName,
      role,
      server: {
        type: 'http',
        name: serverName,
        url: `http://127.0.0.1:${port}${ANTIGRAVITY_ORCHESTRATION_MCP_PATH}`,
        headers: [{ name: 'Authorization', value: `Bearer ${token}` }]
      },
      release: () => {
        if (released) {
          return
        }
        released = true
        activeGrant.revoked = true
        this.grants.delete(token)
      }
    }
  }

  close(): void {
    this.closed = true
    for (const grant of this.grants.values()) {
      grant.revoked = true
    }
    this.grants.clear()
    const server = this.server
    const abort = this.abortListening
    this.server = null
    this.port = 0
    this.listening = null
    this.abortListening = null
    if (server) {
      this.closeServer(server)
    }
    abort?.()
  }

  private closeServer(server: Server): void {
    try {
      server.closeAllConnections()
    } catch {
      // Server may not have begun listening yet.
    }
    try {
      server.close(() => undefined)
    } catch {
      // Server may not have begun listening yet.
    }
  }

  private isGrantActive(grant: ActiveGrant): boolean {
    return !grant.revoked && this.grants.get(grant.token) === grant
  }

  private listen(): Promise<number> {
    if (this.closed) {
      return Promise.reject(new Error('Antigravity orchestration MCP relay is closed.'))
    }
    this.listening ??= new Promise<number>((resolve, reject) => {
      const server = createServer((req, res) => {
        void this.handleRequest(req, res)
      })
      server.requestTimeout = 30_000
      server.headersTimeout = 10_000
      this.server = server
      let settled = false
      const settleError = (error: Error): void => {
        if (settled) {
          return
        }
        settled = true
        if (this.server === server) {
          this.server = null
          this.abortListening = null
        }
        this.listening = null
        this.closeServer(server)
        reject(error)
      }
      this.abortListening = () => {
        settleError(new Error('Antigravity orchestration MCP relay is closed.'))
      }
      server.once('error', (error) => {
        settleError(error)
      })
      server.listen(0, '127.0.0.1', () => {
        if (this.closed || this.server !== server || settled) {
          this.closeServer(server)
          settleError(new Error('Antigravity orchestration MCP relay is closed.'))
          return
        }
        settled = true
        this.abortListening = null
        const address = server.address()
        server.unref()
        this.port = address && typeof address === 'object' ? address.port : 0
        resolve(this.port)
      })
    })
    return this.listening
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (req.headers.origin !== undefined || req.headers.host !== `127.0.0.1:${this.port}`) {
        throw new HttpRefusal(403, 'Not allowed.')
      }
      if (req.url !== ANTIGRAVITY_ORCHESTRATION_MCP_PATH) {
        throw new HttpRefusal(404, 'Not found.')
      }
      const grant = findMatchingGrant(this.grants, bearerToken(req))
      if (!grant) {
        throw new HttpRefusal(401, 'Invalid or revoked Orca MCP token.')
      }
      if (req.method === 'DELETE') {
        writeJson(res, 200, {})
        return
      }
      if (req.method !== 'POST') {
        throw new HttpRefusal(405, 'Method not allowed.')
      }
      const raw = await readBoundedBody(req)
      if (!this.isGrantActive(grant)) {
        throw new HttpRefusal(401, 'Invalid or revoked Orca MCP token.')
      }
      let message: unknown
      try {
        message = JSON.parse(raw)
      } catch {
        writeJson(res, 400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Invalid JSON.' }
        })
        return
      }
      if (!isPlainRecord(message) || typeof message.method !== 'string') {
        writeJson(res, 400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid JSON-RPC request.' }
        })
        return
      }
      if (message.id === undefined) {
        res.writeHead(202)
        res.end()
        return
      }
      const reply = await this.dispatchJsonRpc(grant, message.method, message.params)
      writeJson(res, 200, { jsonrpc: '2.0', id: message.id, ...reply })
    } catch (error) {
      if (res.headersSent) {
        res.destroy()
        return
      }
      const status = error instanceof HttpRefusal ? error.status : 500
      const message = error instanceof Error ? error.message : 'Internal error.'
      writeJson(res, status, { error: message })
    }
  }

  private async dispatchJsonRpc(
    grant: ActiveGrant,
    method: string,
    params: unknown
  ): Promise<{ result: unknown } | { error: { code: number; message: string } }> {
    if (method === 'initialize' || method === 'server/discover') {
      const requested =
        isPlainRecord(params) && typeof params.protocolVersion === 'string'
          ? params.protocolVersion
          : DEFAULT_PROTOCOL_VERSION
      return {
        result: {
          protocolVersion: requested,
          capabilities: { tools: {} },
          serverInfo: { name: 'orca-orchestration', version: '1.0.0' }
        }
      }
    }
    if (method === 'ping') {
      return { result: {} }
    }
    if (method === 'tools/list') {
      return { result: { tools: antigravityOrchestrationMcpToolDefinitions(grant.role) } }
    }
    if (method === 'tools/call') {
      if (!isPlainRecord(params) || typeof params.name !== 'string') {
        return { error: { code: -32602, message: 'Invalid tools/call params.' } }
      }
      const outcome = await executeAntigravityOrchestrationMcpTool(
        {
          runtime: this.runtime,
          dispatcher: this.dispatcher,
          sessionId: grant.sessionId,
          role: grant.role,
          isGrantActive: () => this.isGrantActive(grant),
          nextRequestId: () => `agy-mcp-${++this.requestCounter}`
        },
        params.name,
        params.arguments
      )
      return {
        result: {
          content: [{ type: 'text', text: JSON.stringify(outcome.payload) }],
          ...(outcome.isError ? { isError: true } : {})
        }
      }
    }
    return { error: { code: -32601, message: `Unknown MCP method: ${method}` } }
  }
}
