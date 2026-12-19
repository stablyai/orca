import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { ActionTools } from './action-tools'
import { createFactoryMcpServer, type AuditEntry } from './mcp-tools'
import type { ReadTools } from './read-tools'

/** 32 random bytes in base64url. */
export const MIN_TOKEN_LENGTH = 43
const MAX_BODY_BYTES = 64 * 1024
const DEFAULT_RATE_LIMIT = 120
const RATE_WINDOW_MS = 60_000
const TAILSCALE_INTERFACE = /^(utun\d+|tailscale\d*|Tailscale)$/

export type NetworkInterfaces = Record<
  string,
  { address: string; family: string | number; internal: boolean }[] | undefined
>

// Tailscale hands out 100.64.0.0/10.
function isTailscaleAddress(address: string): boolean {
  const [first, second] = address.split('.').map(Number)
  return first === 100 && second >= 64 && second <= 127
}

/** Only loopback or this machine's Tailscale address: never a wildcard or a LAN address. */
export function resolveBindAddress(
  host: string,
  interfaces: NetworkInterfaces = networkInterfaces()
): string {
  if (host === '127.0.0.1') {
    return host
  }
  const tailnet = Object.entries(interfaces)
    .filter(([name]) => TAILSCALE_INTERFACE.test(name))
    .flatMap(([, addresses]) => addresses ?? [])
    .map(({ address }) => address)
    .filter(isTailscaleAddress)
  if (host === 'tailscale' && tailnet.length === 1) {
    return tailnet[0]
  }
  if (tailnet.includes(host)) {
    return host
  }
  throw new Error('Factory MCP binds only to 127.0.0.1 or the Tailscale address of this machine')
}

const digest = (value: string) => createHash('sha256').update(value).digest()

function createRateLimit(limit: number) {
  let windowStart = 0
  let count = 0
  return () => {
    const now = Date.now()
    if (now - windowStart >= RATE_WINDOW_MS) {
      windowStart = now
      count = 0
    }
    return ++count <= limit
  }
}

async function readBody(req: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    if (!Buffer.isBuffer(chunk)) {
      continue
    }
    size += chunk.length
    // Drain the rest without keeping it, so the client still gets the response.
    if (size <= MAX_BODY_BYTES) {
      chunks.push(chunk)
    }
  }
  return size > MAX_BODY_BYTES ? undefined : Buffer.concat(chunks).toString('utf8')
}

export type FactoryMcpServerOptions = {
  tools: ReadTools
  /** Grants the read scope. Required on loopback too. */
  token: string
  /** Grants the act scope, which includes read. Off unless given. */
  act?: { token: string; tools: ActionTools }
  /** `127.0.0.1`, `tailscale`, or this machine's Tailscale address. */
  host: string
  port: number
  /** Requests per minute. */
  rateLimit?: number
  audit?: (entry: AuditEntry) => void
}

export type FactoryMcpServer = { address: string; port: number; close: () => Promise<void> }

export async function startFactoryMcpServer(
  options: FactoryMcpServerOptions
): Promise<FactoryMcpServer> {
  const { tools, token, act, port, rateLimit = DEFAULT_RATE_LIMIT, audit = () => {} } = options
  const address = resolveBindAddress(options.host)
  if ([token, act?.token].some((value) => value !== undefined && value.length < MIN_TOKEN_LENGTH)) {
    throw new Error(`A token must have at least ${MIN_TOKEN_LENGTH} characters`)
  }
  if (act?.token === token) {
    throw new Error('The act token must differ from the read token')
  }
  const expected = digest(`Bearer ${token}`)
  const expectedAct = act && digest(`Bearer ${act.token}`)
  const secrets = act ? [token, act.token] : [token]
  // Separate counters, so bad tokens cannot lock out the owner of the good one.
  const allowed = createRateLimit(rateLimit)
  const allowedUnauthorized = createRateLimit(rateLimit)
  let hosts: string[] = []

  const reject = (res: ServerResponse, status: number, scope: AuditEntry['scope'] = 'read') => {
    audit({
      time: new Date().toISOString(),
      scope,
      tool: null,
      project: null,
      outcome: status === 429 ? 'rate-limited' : 'rejected'
    })
    res.writeHead(status, { connection: 'close' }).end()
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    // A browser sends Origin; a rebound DNS name shows in Host.
    if (req.headers.origin !== undefined || !hosts.includes(req.headers.host ?? '')) {
      return reject(res, 403)
    }
    const given = digest(req.headers.authorization ?? '')
    const isRead = timingSafeEqual(given, expected)
    const isAct = expectedAct !== undefined && timingSafeEqual(given, expectedAct)
    if (!isRead && !isAct) {
      return reject(res, allowedUnauthorized() ? 401 : 429)
    }
    const scope = isAct ? 'act' : 'read'
    if (!allowed()) {
      return reject(res, 429, scope)
    }
    if (req.url !== '/mcp') {
      return reject(res, 404, scope)
    }
    // Stateless: no sessions, so no server-initiated stream to GET or DELETE.
    if (req.method !== 'POST') {
      return reject(res, 405, scope)
    }
    const raw = await readBody(req)
    if (raw === undefined) {
      return reject(res, 413, scope)
    }
    let body: unknown
    try {
      body = JSON.parse(raw)
    } catch {
      return reject(res, 400, scope)
    }
    // One message per request keeps the rate limit meaningful.
    if (Array.isArray(body)) {
      return reject(res, 400, scope)
    }
    const mcp = createFactoryMcpServer(tools, audit, secrets, isAct ? act?.tools : undefined)
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true
    })
    res.on('close', () => void mcp.close())
    await mcp.connect(transport)
    await transport.handleRequest(req, res, body)
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) {
        res.writeHead(500)
      }
      res.end()
    })
  })
  server.requestTimeout = 30_000
  server.headersTimeout = 10_000
  server.maxConnections = 32
  await new Promise<void>((resolve, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(port, address, resolve)
  })
  const bound = server.address()
  const boundPort = typeof bound === 'object' && bound ? bound.port : port
  hosts = [`${address}:${boundPort}`]
  if (address === '127.0.0.1') {
    hosts.push(`localhost:${boundPort}`)
  }
  return {
    address,
    port: boundPort,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
  }
}
