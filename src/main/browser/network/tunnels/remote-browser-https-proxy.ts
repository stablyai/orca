import { Agent, request, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer } from 'node:https'
import { Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { browserProxyCertificate } from './browser-proxy-certificate'
import {
  normalizeListenerWildcard,
  type RemoteBrowserNetworkTarget
} from './remote-browser-socks-server'
import { pipeUpstreamToClient } from './remote-browser-socks-upstream'

type Open = (target: RemoteBrowserNetworkTarget) => Promise<Duplex>
const parser = { maxHeaderSize: 64 * 1024, insecureHTTPParser: true }

export function createRemoteBrowserHttpsProxy(open: Open): {
  serve(socket: Socket): void
  certificate: string
} {
  const { key, cert, fingerprint } = browserProxyCertificate()
  const openUpstream: Open = async (target) => {
    const stream = await open(normalizeListenerWildcard(target))
    if (stream instanceof Socket) {
      stream.setNoDelay(true)
    }
    return stream
  }
  const agents = new WeakMap<Socket, Agent>()
  const server = createServer(
    {
      key,
      cert,
      ...parser,
      requestTimeout: 0,
      headersTimeout: 0,
      keepAliveTimeout: 60_000
    },
    (req, res) => {
      try {
        const url = new URL(req.url ?? '')
        if (url.protocol !== 'http:') {
          res.destroy()
          return
        }
        // Connection-bound authentication must never cross browser sockets.
        let agent = agents.get(req.socket)
        if (!agent) {
          agent = tunnelAgent(openUpstream, req.socket)
          agents.set(req.socket, agent)
        }
        forward(req, res, url, agent)
      } catch {
        res.destroy()
      }
    }
  )
  server.setTimeout(0)
  server.on('connect', (req, client, head) => {
    if (!(client instanceof Socket)) {
      client.destroy()
      return
    }
    client.on('error', () => client.destroy())
    void connect(openUpstream, req, client, head).catch(() => client.destroy())
  })
  return {
    certificate: fingerprint,
    serve(socket) {
      socket.setNoDelay(true)
      server.emit('connection', socket)
    }
  }
}

function hostname(url: URL): string {
  return url.hostname.replace(/^\[(.*)\]$/, '$1')
}

async function connect(
  open: Open,
  req: IncomingMessage,
  socket: Socket,
  head: Buffer
): Promise<void> {
  const url = new URL(`https://${req.url}`)
  const upstream = await open({ host: hostname(url), port: Number(url.port || 443) })
  if (socket.destroyed) {
    upstream.destroy()
    return
  }
  socket.once('close', () => upstream.destroy())
  upstream.once('error', () => socket.destroy())
  upstream.once('close', () => socket.destroySoon())
  socket.setTimeout(0)
  socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
  if (head.length) {
    upstream.write(head)
  }
  socket.pipe(upstream)
  pipeUpstreamToClient(upstream, socket)
}

function tunnelAgent(open: Open, client: Socket): Agent {
  const agent = new Agent({ keepAlive: true })
  client.once('close', () => agent.destroy())
  // Tunnel duplexes have no OS socket to ref or configure TCP keepalive on.
  agent.keepSocketAlive = (stream) => !stream.destroyed
  agent.createConnection = ({ host, port }, done) => {
    void open({ host: String(host), port: Number(port) }).then(
      (stream) => {
        if (client.destroyed) {
          stream.destroy()
        }
        // A pooled stream must close on remote EOF. CONNECT stays half-open.
        stream.allowHalfOpen = false
        if (!('ref' in stream)) {
          Object.assign(stream, { ref: () => stream })
        }
        done!(null, stream)
      },
      (error: unknown) =>
        done!(error instanceof Error ? error : new Error('browser_proxy_open_failed'), client)
    )
    return undefined
  }
  return agent
}

function endToEndHeaders(message: IncomingMessage): string[] {
  const skip = new Set([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'proxy-connection',
    'te',
    'trailer',
    'upgrade'
  ])
  if (message.headers['transfer-encoding']) {
    skip.add('content-length')
  }
  if (message.statusCode) {
    skip.add('transfer-encoding')
  }
  for (const token of message.headers.connection?.split(',') ?? []) {
    skip.add(token.trim().toLowerCase())
  }
  const result: string[] = []
  const raw = message.rawHeaders
  for (let i = 0; i < raw.length; i += 2) {
    if (!skip.has(raw[i]!.toLowerCase())) {
      result.push(raw[i]!, raw[i + 1]!)
    }
  }
  return result
}

function forward(req: IncomingMessage, res: ServerResponse, url: URL, agent: Agent): void {
  const outgoing = request(
    {
      agent,
      ...parser,
      method: req.method,
      hostname: hostname(url),
      port: url.port || 80,
      path: url.pathname + url.search,
      headers: endToEndHeaders(req)
    },
    (reply) => {
      reply.on('error', () => res.destroy())
      if (!reply.statusCode || reply.statusCode === 407) {
        reply.destroy()
        res.destroy()
        return
      }
      try {
        res.writeHead(reply.statusCode, reply.statusMessage, endToEndHeaders(reply))
        res.flushHeaders()
        reply.pipe(res)
      } catch {
        reply.destroy()
        res.destroy()
      }
    }
  )
  outgoing.on('socket', (socket) => {
    const source: Duplex & { settleRead?: (bytes: number) => void } = socket
    if (source.settleRead) {
      const consume = (chunk: Buffer): void => source.settleRead?.(chunk.length)
      source.on('data', consume)
      outgoing.once('close', () => source.off('data', consume))
    }
  })
  outgoing.on('error', () => res.destroy())
  outgoing.on('upgrade', (_reply, socket) => {
    socket.destroy()
    res.destroy()
  })
  res.once('close', () => {
    if (!res.writableFinished) {
      outgoing.destroy()
    }
  })
  req.on('error', () => outgoing.destroy())
  req.pipe(outgoing)
}
