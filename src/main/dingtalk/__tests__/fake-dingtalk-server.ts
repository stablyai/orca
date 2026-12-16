import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'

type Reply = { status?: number; json: unknown; headers?: Record<string, string> }

export async function fakeDingTalkServer(autoPong = true) {
  const requests: { path: string; body: Record<string, unknown> }[] = []
  const traffic = new EventEmitter()
  const replies = new Map<string, Reply[]>()
  const handlers = new Map<string, (body: Record<string, unknown>) => Reply>()
  let url = ''
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      chunks.push(chunk)
    }
    const path = (req.url ?? '/').split('?')[0]
    const request = {
      path,
      body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}
    }
    requests.push(request)
    traffic.emit(path, request)
    const reply = handlers.get(path)?.(request.body) ??
      replies.get(path)?.shift() ?? {
        json: path.endsWith('/open')
          ? { ticket: 'test ticket', endpoint: url.replace('http:', 'ws:') }
          : path.endsWith('/accessToken')
            ? { accessToken: 'token-fixture', expireIn: 7_200 }
            : { success: true }
      }
    res.writeHead(reply.status ?? 200, { 'content-type': 'application/json', ...reply.headers })
    res.end(JSON.stringify(reply.json))
  })
  const ws = new WebSocketServer({ server, autoPong })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('missing local test server')
  }
  url = `http://127.0.0.1:${address.port}`
  return {
    url,
    ws,
    requests,
    reply(path: string, ...responses: Reply[]) {
      replies.set(path, responses)
    },
    respond(path: string, handler: (body: Record<string, unknown>) => Reply) {
      handlers.set(path, handler)
    },
    async nextRequest(path: string): Promise<(typeof requests)[number]> {
      const [request] = await once(traffic, path)
      return request
    },
    async nextSocket(): Promise<WebSocket> {
      const [socket] = await once(ws, 'connection')
      return socket
    },
    async close() {
      for (const socket of ws.clients) {
        socket.terminate()
      }
      ws.close()
      server.closeAllConnections()
      const closed = once(server, 'close')
      server.close()
      await closed
    }
  }
}

export async function exchangeFrame(
  socket: WebSocket,
  type: string,
  topic: string,
  messageId: string,
  data: object
): Promise<unknown> {
  const reply = once(socket, 'message')
  socket.send(JSON.stringify({ type, headers: { topic, messageId }, data: JSON.stringify(data) }))
  const [raw] = await reply
  return JSON.parse(raw.toString())
}
