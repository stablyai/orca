import { createHash } from 'node:crypto'
import { get } from 'node:https'
import { createServer } from 'node:net'
import { createRemoteBrowserHttpsProxy } from './remote-browser-https-proxy'
import { browserProxyCertificate } from './browser-proxy-certificate'
import { verifyBrowserProxyCertificate } from '../../routing/sessions/browser-route-session-policy'
import { once } from 'node:events'
import { Duplex, PassThrough } from 'node:stream'
import { expect, it } from 'vitest'
import { HttpConnectTunnelSocket } from './http-connect-tunnel-socket'
import { SystemSshSocksClientSocket } from './system-ssh-socks-client-socket'

const target = { host: 'server.example', port: 443 }

function proxy() {
  const replies = new PassThrough()
  const requests = new PassThrough()
  const transport = Duplex.from({ readable: replies, writable: requests })
  return { replies, requests, open: async () => transport }
}

it('delivers destination bytes arriving with the end of a fragmented SOCKS reply', async () => {
  const { replies, requests, open } = proxy()
  const tunnel = new SystemSshSocksClientSocket(target, open)
  try {
    await once(requests, 'data')
    const request = once(requests, 'data')
    replies.write(Buffer.from([5, 0]))
    await request
    const data = once(tunnel, 'data')
    const payload = Buffer.alloc(2048, 42)
    replies.write(Buffer.from([5, 0, 0, 3]))
    replies.write(Buffer.concat([Buffer.from([1, 97, 1, 187]), payload]))
    const [received] = await data
    expect(Buffer.from(received)).toEqual(payload)
  } finally {
    tunnel.on('error', () => {})
    tunnel.destroy()
  }
})

it('keeps informational HTTP responses separate from the final tunnel payload', async () => {
  const { replies, requests, open } = proxy()
  const tunnel = new HttpConnectTunnelSocket(new URL('http://proxy.example'), target, open)
  try {
    await once(requests, 'data')
    const data = once(tunnel, 'data')
    replies.write('HTTP/1.1 103 Early Hints\r\n\r')
    replies.write('\nHTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\n\r\npayload')
    const [received] = await data
    expect(received.toString()).toBe('payload')
  } finally {
    tunnel.on('error', () => {})
    tunnel.destroy()
  }
})

it('sends no destination to a trusted proxy listener with a different certificate', async () => {
  const destinations: string[] = []
  const proxy = createRemoteBrowserHttpsProxy(async ({ host }) => {
    destinations.push(host)
    throw new Error('unexpected destination')
  })
  const listener = createServer(proxy.serve)
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  try {
    const address = listener.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP listener')
    }
    const result = await new Promise<string>((resolve) => {
      get(
        {
          host: '127.0.0.1',
          port: address.port,
          ca: browserProxyCertificate().cert,
          agent: false,
          servername: 'orca-browser-proxy.invalid',
          path: 'http://server.example/',
          checkServerIdentity(host, peer) {
            const fingerprint = `sha256/${createHash('sha256').update(peer.raw).digest('base64')}`
            const decision = verifyBrowserProxyCertificate(
              host,
              fingerprint,
              'sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
            )
            return decision === -2 ? new Error('pin mismatch') : undefined
          }
        },
        (response) => {
          response.resume()
          resolve('connected')
        }
      ).on('error', (error) => resolve(error.message))
    })
    expect(destinations).toEqual([])
    expect(result).toBe('pin mismatch')
  } finally {
    listener.close()
  }
})
