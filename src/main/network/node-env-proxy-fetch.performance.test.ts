// Perf contract for STA-25464 (#62040): headless env-proxied fetch must reuse warm proxy tunnels and connections.
import { createServer as createHttpServer, type Server } from 'node:http'
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https'
import { connect as netConnect, type Socket } from 'node:net'
import * as tls from 'node:tls'
import { afterEach, describe, expect, it } from 'vitest'
import { fetchWithNodeEnvProxy as proxyFetch } from './node-env-proxy-fetch'
import { createSelfSignedCertForHost } from './node-env-proxy-fetch.test-fixture'

type Cleanups = (() => Promise<void> | void)[]

function listen(server: Server | HttpsServer, cleanups: Cleanups): Promise<number> {
  const sockets = new Set<Socket>()
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') {
        reject(new Error('Expected TCP address'))
        return
      }
      cleanups.push(() => {
        sockets.forEach((socket) => socket.destroy())
        return new Promise<void>((done) => server.close(() => done()))
      })
      resolve(addr.port)
    })
  })
}

describe('fetchWithNodeEnvProxy connection pooling perf contract', () => {
  const cleanups: Cleanups = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!()
    }
  })

  it('reuses one CONNECT tunnel and TLS handshake across sequential HTTPS tool calls', async () => {
    let tlsHandshakes = 0
    let originRequests = 0
    const { key, cert } = createSelfSignedCertForHost('tools.example.test')
    const origin = createHttpsServer({ key, cert }, (req, res) => {
      originRequests += 1
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        res
          .writeHead(200, { 'content-type': 'text/plain' })
          .end(`ok:${Buffer.concat(chunks).toString()}`)
      })
    })
    origin.on('secureConnection', () => {
      tlsHandshakes += 1
    })
    const originPort = await listen(origin, cleanups)

    const defaultCas = tls.getCACertificates('default')
    tls.setDefaultCACertificates([...defaultCas, cert])
    cleanups.push(() => tls.setDefaultCACertificates(defaultCas))

    const connects: string[] = []
    const proxyServer = createHttpServer((_req, res) => res.writeHead(405).end())
    proxyServer.on('connect', (req, clientSocket: Socket, head) => {
      connects.push(req.url ?? '')
      const upstream = netConnect(originPort, '127.0.0.1', () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length > 0) {
          upstream.write(head)
        }
        upstream.pipe(clientSocket)
        clientSocket.pipe(upstream)
      })
      upstream.on('error', () => clientSocket.destroy())
      clientSocket.on('error', () => upstream.destroy())
    })
    const proxyPort = await listen(proxyServer, cleanups)

    const env = { HTTPS_PROXY: `http://alice:secret@127.0.0.1:${proxyPort}` }
    for (let i = 0; i < 5; i += 1) {
      const response = await proxyFetch(
        'https://tools.example.test/mcp',
        { method: 'POST', headers: { 'content-type': 'text/plain' }, body: `call-${i}` },
        env
      )
      expect(response.status).toBe(200)
      expect(await response.text()).toBe(`ok:call-${i}`)
    }

    expect(originRequests).toBe(5)
    expect(connects).toEqual(['tools.example.test:443'])
    expect(tlsHandshakes).toBe(1)
  })

  it('reuses one TCP connection to the proxy across sequential plain HTTP requests', async () => {
    let tcpConnections = 0
    let httpRequests = 0
    const proxyServer = createHttpServer((_req, res) => {
      httpRequests += 1
      res.writeHead(200, { 'content-type': 'text/plain' }).end(`ok-${httpRequests}`)
    })
    proxyServer.on('connection', () => {
      tcpConnections += 1
    })
    const proxyPort = await listen(proxyServer, cleanups)

    const env = { HTTP_PROXY: `http://alice:secret@127.0.0.1:${proxyPort}` }
    for (let i = 1; i <= 5; i += 1) {
      const response = await proxyFetch('http://plain.example.test/ping', undefined, env)
      expect(response.status).toBe(200)
      expect(await response.text()).toBe(`ok-${i}`)
    }

    expect(httpRequests).toBe(5)
    expect(tcpConnections).toBe(1)
  })
})
