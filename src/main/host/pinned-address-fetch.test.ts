import http from 'node:http'
import { getSystemErrorMap } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchWithPinnedAddresses } from './pinned-address-fetch'

let server: http.Server | undefined

function portOf(listening: http.Server): number {
  const address = listening.address()
  if (!address || typeof address === 'string') {
    throw new Error('server is not listening on a port')
  }
  return address.port
}
afterEach(() => {
  server?.close()
  vi.restoreAllMocks()
})

type TcpWrapBinding = { TCP: { prototype: { connect(): number } } }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tcp_wrap is the binding net.Socket dials through; connect returns a negative errno when the OS fails the dial at once.
const nodeProcess = process as unknown as { binding(name: 'tcp_wrap'): TcpWrapBinding }
const tcpWrap = nodeProcess.binding('tcp_wrap')

describe('fetchWithPinnedAddresses', () => {
  it('connects to the pinned address and keeps the original Host, never re-resolving the name', async () => {
    let seenHost = ''
    server = http.createServer((req, res) => {
      seenHost = req.headers.host ?? ''
      res.writeHead(200, { 'content-type': 'image/png' }).end('png')
    })
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
    const port = portOf(server)

    // rebind.invalid cannot resolve; only the pinned address can reach the server.
    const response = await fetchWithPinnedAddresses(`http://rebind.invalid:${port}/f.png`, {}, [
      { address: '127.0.0.1' }
    ])

    expect(await response.text()).toBe('png')
    expect(seenHost).toBe(`rebind.invalid:${port}`)
  })

  it('hands a redirect back unfollowed', async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(302, { location: 'http://10.0.0.1/x' }).end()
    })
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
    const port = portOf(server)

    const response = await fetchWithPinnedAddresses(`http://rebind.invalid:${port}/`, {}, [
      { address: '127.0.0.1' }
    ])

    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('http://10.0.0.1/x')
  })

  it('rejects with the dial error, without an uncaught socket error, when every pinned dial fails at once', async () => {
    const [addressNotAvailable] = [...getSystemErrorMap()].find(
      ([, [name]]) => name === 'EADDRNOTAVAIL'
    )!
    vi.spyOn(tcpWrap.TCP.prototype, 'connect').mockReturnValue(addressNotAvailable)

    await expect(
      fetchWithPinnedAddresses('https://rebind.invalid/', {}, [
        { address: '127.0.0.1' },
        { address: '127.0.0.2' }
      ])
    ).rejects.toMatchObject({ name: 'AggregateError', code: 'EADDRNOTAVAIL' })
  })

  it('rejects, rather than throwing in the socket callback, for a status Response cannot carry', async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(600).end()
    })
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))

    await expect(
      fetchWithPinnedAddresses(`http://rebind.invalid:${portOf(server)}/`, {}, [
        { address: '127.0.0.1' }
      ])
    ).rejects.toThrow(RangeError)
  })

  it('keeps backpressure instead of buffering a body the consumer has not read', async () => {
    const total = 8 * 1024 * 1024
    const chunk = Buffer.alloc(64 * 1024, 0x61)
    const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
    let written = 0
    server = http.createServer((_req, res) => {
      res.on('error', () => {})
      res.writeHead(200, { 'content-type': 'image/png' })
      const pump = async (): Promise<void> => {
        while (written < total) {
          const accepted = res.write(chunk)
          written += chunk.length
          await (accepted
            ? nextTurn()
            : new Promise<void>((resolve) => res.once('drain', () => resolve())))
        }
        res.end()
      }
      void pump().catch(() => {})
    })
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))

    const response = await fetchWithPinnedAddresses(
      `http://rebind.invalid:${portOf(server)}/f.png`,
      {},
      [{ address: '127.0.0.1' }]
    )

    // Leave the body unread: pull-driven delivery stops at the socket buffer, so the server never
    // gets far past it; a flowing body would drain the whole thing into the response queue.
    for (let turn = 0; turn < 2000; turn += 1) {
      await nextTurn()
    }

    expect(written).toBeLessThan(total / 2)

    if (response.body) {
      await response.body.cancel().catch(() => {})
    }
  })
})
