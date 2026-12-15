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

  it('sends the caller headers, so a WAF that blocks requests without a User-Agent lets the icon through', async () => {
    let seenAgent: string | undefined
    server = http.createServer((req, res) => {
      seenAgent = req.headers['user-agent']
      res.writeHead(200, { 'content-type': 'image/png' }).end('png')
    })
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
    const port = portOf(server)

    const response = await fetchWithPinnedAddresses(
      `http://rebind.invalid:${port}/favicon.ico`,
      { headers: { 'user-agent': 'Mozilla/5.0 Electron' } },
      [{ address: '127.0.0.1' }]
    )

    expect(await response.text()).toBe('png')
    expect(seenAgent).toBe('Mozilla/5.0 Electron')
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
})
