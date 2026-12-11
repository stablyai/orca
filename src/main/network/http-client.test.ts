import { createServer } from 'node:http'
import type { Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getMainHttpClient, setMainHttpClient } from './http-client'

type Cleanup = () => Promise<void>
const cleanups: Cleanup[] = []

afterEach(async () => {
  setMainHttpClient(null)
  vi.unstubAllGlobals()
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

async function startProxy(): Promise<{ port: number; requests: string[] }> {
  const requests: string[] = []
  const sockets = new Set<Socket>()
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`)
    res.writeHead(200, { 'content-type': 'text/plain' }).end('via-proxy')
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  const port = await new Promise<number>((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('Expected a TCP address'))
        return
      }
      resolve(address.port)
    })
  })
  cleanups.push(
    () =>
      new Promise<void>((done) => {
        sockets.forEach((socket) => socket.destroy())
        server.close(() => done())
      })
  )
  return { port, requests }
}

describe('headless MainHttpClient.fetchThroughProxy', () => {
  it('routes the request through the configured proxy instead of going direct', async () => {
    const proxy = await startProxy()
    const response = await getMainHttpClient().fetchThroughProxy!(
      { httpProxyUrl: `http://127.0.0.1:${proxy.port}` },
      'http://usage.invalid/check'
    )
    expect(await response.text()).toBe('via-proxy')
    // An http target through a proxy is an absolute-form request on the proxy, never DNS at the origin.
    expect(proxy.requests).toEqual(['GET http://usage.invalid/check'])
  })

  it('fails closed without a direct fetch when node fetch cannot tunnel the proxy scheme', async () => {
    const directFetch = vi.fn(async () => new Response('direct'))
    vi.stubGlobal('fetch', directFetch)
    const client = getMainHttpClient()

    await expect(
      client.fetchThroughProxy!(
        { httpProxyUrl: 'socks5://127.0.0.1:1080' },
        'http://usage.invalid/check'
      )
    ).rejects.toThrow('Proxy settings are invalid')
    await expect(client.fetchThroughProxy!({}, 'http://usage.invalid/check')).rejects.toThrow(
      'Proxy settings are invalid'
    )
    expect(directFetch).not.toHaveBeenCalled()
  })
})
