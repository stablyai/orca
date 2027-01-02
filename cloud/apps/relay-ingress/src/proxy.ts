// Stateless ingress for the relay edge: terminates TLS for one public hostname and re-originates
// every request to the edge Worker over TLS, adding the signed ingress header (origin the client
// dialled + client address). WebSocket upgrades become a raw byte pipe once the request head is
// sent, so frames, close codes and the edge's own refusals pass through unchanged.
// Logs carry counts only: never addresses, paths (they hold host ids) or headers (they hold tokens).
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import { Agent, createServer as createHttpsServer, request as httpsRequest } from 'node:https'
import { isIP, type Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import { INGRESS_HEADER, signIngressHeader } from '@orca-cloud/relay-contract/ingress-header'

export type IngressConfig = {
  name: string
  publicOrigin: string
  upstream: URL
  secret: string
  // Extra trust for the upstream certificate (local tests only; production uses the system store).
  upstreamCa?: string | Buffer
  tls: { key: string | Buffer; cert: string | Buffer }
  idleTimeoutMs: number
  // SIGTERM: health fails at once; after drainDelayMs (load balancer notices) the listener closes;
  // tunnels still open after drainMs more are cut.
  drainDelayMs: number
  drainMs: number
  log?: (event: Record<string, unknown>) => void
}

// Inbound headers a client must never be able to set on the edge hop, and hop-by-hop headers.
const STRIPPED =
  /^(host|x-orca-ingress.*|x-orca-client-.*|x-edge-.*|cf-.*|x-forwarded-.*|forwarded|x-real-ip|true-client-ip)$/i
const HOP =
  /^(connection|keep-alive|proxy-connection|proxy-authorization|te|trailer|transfer-encoding|upgrade)$/i
const ROUTED = /^\/(health$|v1\/)/
const UNSAFE_RAW_PATH = /(?:^|\/)\.\.?(?:\/|$)|[\\\r\n]|%(?:2e|2f|5c)/i

function isRoutedUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl || !ROUTED.test(rawUrl)) {
    return false
  }
  const path = rawUrl.split('?', 1)[0]!
  return !UNSAFE_RAW_PATH.test(path)
}

const clientIp = (socket: Socket) => (socket.remoteAddress ?? '').replace(/^::ffff:(?=\d+\.)/, '')
const route = (path: string) =>
  /^\/v1\/(host\/control|connect|host\/data)/.exec(path)?.[1]?.replace('host/', '') ?? 'other'

export function createIngressProxy(config: IngressConfig) {
  const log =
    config.log ??
    ((event) => console.log(JSON.stringify({ at: new Date().toISOString(), ...event })))
  const upstreamPort = Number(config.upstream.port || 443)
  const servername = isIP(config.upstream.hostname) ? undefined : config.upstream.hostname
  const agent = new Agent({ keepAlive: true, servername, ca: config.upstreamCa })
  // Cache latest upstream TLS ticket so WS upgrades resume TLS without holding idle sockets.
  let upstreamTlsSession: Buffer | undefined
  const tunnels = new Set<Socket>()
  const stats = {
    tunnels: 0,
    opened: 0,
    upstreamErrors: 0,
    upgrades: {} as Record<string, number>,
    requests: 0
  }
  let draining = false
  let activeRequests = 0

  async function outboundHeaders(
    req: IncomingMessage,
    keepHop: boolean
  ): Promise<[string, string][]> {
    const out: [string, string][] = []
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i]!
      if (STRIPPED.test(name) || (!keepHop && HOP.test(name))) {
        continue
      }
      out.push([name, req.rawHeaders[i + 1]!])
    }
    out.push(['host', config.upstream.host])
    out.push([
      INGRESS_HEADER,
      await signIngressHeader(config.secret, {
        name: config.name,
        origin: config.publicOrigin,
        clientIp: clientIp(req.socket)
      })
    ])
    return out
  }

  function idle(socket: Socket, onIdle: () => void): void {
    socket.setTimeout(config.idleTimeoutMs, onIdle)
    socket.setKeepAlive(true, 30_000)
    socket.setNoDelay(true)
  }

  async function onUpgrade(req: IncomingMessage, client: Socket, head: Buffer): Promise<void> {
    client.on('error', () => client.destroy())
    const isWebSocketUpgrade =
      req.method === 'GET' && /^websocket$/i.test(String(req.headers.upgrade ?? '').trim())
    if (draining || !isRoutedUrl(req.url) || !req.url!.startsWith('/v1/') || !isWebSocketUpgrade) {
      const code = draining
        ? 503
        : !isRoutedUrl(req.url) || !req.url!.startsWith('/v1/')
          ? 404
          : 400
      const reason =
        code === 503 ? 'Service Unavailable' : code === 404 ? 'Not Found' : 'Bad Request'
      client.end(`HTTP/1.1 ${code} ${reason}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`)
      return
    }
    client.pause()
    const kind = route(req.url ?? '')
    const headers = await outboundHeaders(req, true)
    // A client that closed during the await already fired 'close', so nothing would untrack it.
    if (client.destroyed) {
      return
    }
    const upstream = tlsConnect({
      host: config.upstream.hostname,
      port: upstreamPort,
      servername,
      ca: config.upstreamCa,
      ALPNProtocols: ['http/1.1'],
      ...(upstreamTlsSession ? { session: upstreamTlsSession } : {})
    })
    upstream.on('session', (session: Buffer) => {
      upstreamTlsSession = session
    })
    tunnels.add(client)
    stats.opened++
    stats.tunnels = tunnels.size
    const both = () => {
      client.destroy()
      upstream.destroy()
    }
    idle(client, both)
    idle(upstream, both)
    upstream.on('error', () => {
      upstreamTlsSession = undefined
      stats.upstreamErrors++
      if (!client.writable || client.bytesWritten > 0) {
        return both()
      }
      client.end('HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\ncontent-length: 0\r\n\r\n')
    })
    upstream.write(
      `${req.method} ${req.url} HTTP/1.1\r\n${headers.map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`
    )
    // TLS can split the HTTP status across events; observe only its first 12 bytes before piping client writes.
    const prefixLength = 12
    let partialPrefix: Buffer | undefined
    let upgraded = false
    const recordStatus = (chunk: Buffer): void => {
      const prefix = partialPrefix
        ? Buffer.concat([partialPrefix, chunk.subarray(0, prefixLength - partialPrefix.length)])
        : chunk.subarray(0, prefixLength)
      if (prefix.length < prefixLength) {
        partialPrefix = Buffer.from(prefix)
        return
      }
      upstream.off('data', recordStatus)
      partialPrefix = undefined
      const code = /^HTTP\/1\.[01] ([1-5]\d{2})$/.exec(prefix.toString('latin1'))?.[1]
      if (code) {
        const status = `${kind}:${code}`
        stats.upgrades[status] = (stats.upgrades[status] ?? 0) + 1
      }
      if (code === '101' && !client.destroyed && upstream.writable) {
        upgraded = true
        if (head.length) {
          upstream.write(head)
        }
        client.pipe(upstream)
        client.resume()
      } else {
        // Non-101 responses must never leave a raw client-to-upstream HTTP/1.1 pipe open,
        // while still letting upstream finish sending any response body before closing.
        client.once('end', () => upstream.end())
        client.resume()
      }
    }
    upstream.on('data', recordStatus)
    upstream.pipe(client)
    client.on('close', () => {
      tunnels.delete(client)
      stats.tunnels = tunnels.size
      upstream.end()
      setTimeout(() => upstream.destroy(), 5_000).unref()
    })
    upstream.on('close', () => {
      if (upgraded) {
        client.end()
      } else {
        client.end(() => client.destroy())
      }
      setTimeout(() => client.destroy(), 5_000).unref()
    })
  }

  async function onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isRoutedUrl(req.url)) {
      res.writeHead(404, { 'content-length': 0 }).end()
      return
    }
    stats.requests++
    activeRequests++
    res.once('close', () => {
      activeRequests--
    })
    const upstream = httpsRequest({
      agent,
      host: config.upstream.hostname,
      port: upstreamPort,
      method: req.method,
      path: req.url,
      headers: (await outboundHeaders(req, false)).flat()
    })
    upstream.on('response', (up) => {
      const headers: string[] = []
      for (let i = 0; i < up.rawHeaders.length; i += 2) {
        if (!HOP.test(up.rawHeaders[i]!)) {
          headers.push(up.rawHeaders[i]!, up.rawHeaders[i + 1]!)
        }
      }
      res.writeHead(up.statusCode ?? 502, headers)
      up.pipe(res)
    })
    upstream.on('error', () => {
      stats.upstreamErrors++
      if (!res.headersSent) {
        res.writeHead(502, { 'content-length': 0 })
      }
      res.end()
    })
    req.pipe(upstream)
  }

  const server = createHttpsServer({ ...config.tls, ALPNProtocols: ['http/1.1'] })
  server.keepAliveTimeout = 65_000
  server.on('request', (req, res) => void onRequest(req, res).catch(() => res.destroy()))
  server.on(
    'upgrade',
    (req, socket: Socket, head) => void onUpgrade(req, socket, head).catch(() => socket.destroy())
  )
  server.on('tlsClientError', () => {})

  // Load balancer health and counters, on a separate plain port that is never public.
  const health = createHttpServer((req, res) => {
    if (req.url === '/stats') {
      return void res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ draining, ...stats }))
    }
    res.writeHead(draining ? 503 : 200, { 'content-length': 0 }).end()
  })

  async function drain(): Promise<void> {
    if (draining) {
      return
    }
    draining = true
    log({ event: 'drain_start', tunnels: tunnels.size })
    await new Promise((r) => setTimeout(r, config.drainDelayMs))
    server.close()
    server.closeIdleConnections()
    const deadline = Date.now() + config.drainMs
    while (tunnels.size > 0 || activeRequests > 0) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        break
      }
      await new Promise((r) => setTimeout(r, Math.min(200, remaining)))
    }
    const cut = tunnels.size
    for (const socket of tunnels) {
      socket.destroy()
    }
    server.closeAllConnections()
    health.close()
    agent.destroy()
    log({ event: 'drain_done', cut })
  }

  return {
    server,
    health,
    drain,
    stats,
    reloadTls: (tls: IngressConfig['tls']) => server.setSecureContext(tls),
    log
  }
}
