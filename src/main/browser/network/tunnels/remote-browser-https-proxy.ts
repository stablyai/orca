import { once } from 'node:events'
import { Agent, request, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer } from 'node:https'
import { Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { BROWSER_NETWORK_TUNNEL_CONNECT_TIMEOUT_MS } from './browser-network-tunnel-stream-state'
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
  const clients = new WeakMap<Socket, ReturnType<typeof httpClient>>()
  const server = createServer(
    {
      key,
      cert,
      ...parser,
      requestTimeout: 0,
      headersTimeout: 0,
      keepAliveTimeout: 60_000
    },
    function handle(req, res) {
      // A pipelined request waits for the preceding response to release the socket.
      if (!res.socket) {
        res.once('socket', () => handle(req, res))
        return
      }
      let send = clients.get(req.socket)
      if (!send) {
        send = httpClient(openUpstream, req.socket)
        clients.set(req.socket, send)
      }
      void send(req, res).catch(() => res.destroy())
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
  upstream.on('error', () => socket.destroy())
  if (socket.destroyed || upstream.destroyed) {
    upstream.destroy()
    socket.destroy()
    return
  }
  socket.once('close', () => upstream.destroy())
  upstream.once('close', () => socket.destroySoon())
  socket.setTimeout(0)
  socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
  if (head.length) {
    upstream.write(head)
  }
  socket.pipe(upstream)
  pipeUpstreamToClient(upstream, socket)
}

function httpClient(open: Open, client: Socket) {
  let site: { origin: string; stream: Duplex; agent: Agent } | undefined
  let response: ServerResponse
  const end = (): void => {
    if (response.writableFinished) {
      client.destroySoon()
    } else {
      response.once('finish', () => client.destroySoon())
    }
  }
  client.once('close', () => site?.stream.destroy())

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '')
    if (url.protocol !== 'http:' || site?.stream.destroyed) {
      res.destroy()
      return
    }
    response = res
    if (site?.origin !== url.origin) {
      if (site) {
        const signal = AbortSignal.timeout(BROWSER_NETWORK_TUNNEL_CONNECT_TIMEOUT_MS)
        await once(site.stream.off('close', end).end(), 'close', { signal })
        if (client.destroyed) {
          return
        }
      }
      const stream = await open({ host: hostname(url), port: Number(url.port || 80) })
      // Until the agent takes the stream and brings its own listener.
      const failOpening = (): void => void client.destroy()
      stream.on('error', failOpening)
      if (stream.destroyed) {
        res.destroy()
        return
      }
      if (client.destroyed) {
        stream.destroy()
        return
      }
      // A browser connection owns one origin at a time, including its authentication.
      const agent = new Agent({ keepAlive: true, maxSockets: 1 })
      agent.createConnection = () => stream
      agent.keepSocketAlive = () => !stream.destroyed
      if (!('ref' in stream)) {
        Object.assign(stream, { ref: () => stream })
      }
      stream.allowHalfOpen = false
      site = { origin: url.origin, stream, agent }
      stream.once('close', end)
      forward(req, res, url, agent)
      stream.off('error', failOpening)
      return
    }
    forward(req, res, url, site.agent)
  }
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
        res.shouldKeepAlive &&= outgoing.shouldKeepAlive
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
