import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { connect } from 'node:net'
import { afterEach, expect, it } from 'vitest'
import { readBody } from './bot-tool-relay-requests'

const servers: Server[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void
): Promise<number> {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP address')
  }
  return address.port
}

it('rejects immediately when the request already closed before readBody is called', async () => {
  const outcome = Promise.withResolvers<Promise<Buffer>>()
  const port = await startServer((req, res) => {
    req.on('error', () => {})
    req.once('close', () => {
      outcome.resolve(readBody(req))
      res.destroy()
    })
  })

  const socket = connect(port, '127.0.0.1', () => {
    socket.end('POST / HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 100\r\n\r\npartial')
  })
  socket.on('error', () => {})

  const bodyPromise = await outcome.promise
  await expect(bodyPromise).rejects.toThrow('The request closed before completing.')
})

it('reads a complete POST body normally', async () => {
  const outcome = Promise.withResolvers<Buffer>()
  const port = await startServer((req, res) => {
    void readBody(req).then((body) => {
      outcome.resolve(body)
      res.writeHead(200)
      res.end('ok')
    })
  })

  const socket = connect(port, '127.0.0.1', () => {
    socket.end(
      'POST / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nContent-Length: 5\r\n\r\nhello'
    )
  })
  socket.on('error', () => {})
  socket.resume()

  const body = await outcome.promise
  expect(body.toString('utf8')).toBe('hello')
})
