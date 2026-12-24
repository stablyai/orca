import http from 'node:http'
import { networkInterfaces } from 'node:os'
import type { Duplex } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalhostWorktreeLabelProxy } from './localhost-worktree-label-proxy'

const hasIpv6Loopback = Object.values(networkInterfaces()).some((addresses) =>
  addresses?.some((address) => address.address === '::1')
)

const proxy = new LocalhostWorktreeLabelProxy()
const upstreams: http.Server[] = []
const upgraded: Duplex[] = []

async function startUpstream(host: '127.0.0.1' | '::1') {
  const seenHosts: string[] = []
  const seenPaths: string[] = []
  const server = http.createServer((request, response) => {
    seenHosts.push(request.headers.host ?? '')
    seenPaths.push(request.url ?? '')
    response.end('upstream ok')
  })
  server.on('upgrade', (request, socket) => {
    seenHosts.push(request.headers.host ?? '')
    upgraded.push(socket)
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
    )
    socket.on('data', (chunk) => socket.write(chunk))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, host, resolve)
  })
  upstreams.push(server)
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('upstream has no port')
  }
  const route = await proxy.registerRoute({
    targetUrl: `http://${host === '::1' ? '[::1]' : host}:${address.port}/`,
    projectName: 'demo',
    worktreeName: 'feature',
    worktreeId: 'wt-1',
    repoId: 'repo-1'
  })
  return { labelled: new URL(route.url), port: address.port, seenHosts, seenPaths }
}

function request(labelled: URL, headers: http.OutgoingHttpHeaders = {}): http.ClientRequest {
  return http.request({
    host: '127.0.0.1',
    port: Number(labelled.port),
    path: labelled.pathname + labelled.search,
    headers: { host: labelled.host, ...headers }
  })
}

afterEach(async () => {
  upgraded.splice(0).forEach((socket) => socket.destroy())
  await Promise.all(
    upstreams.splice(0).map(
      (server) =>
        new Promise((resolve) => {
          server.close(resolve)
          server.closeAllConnections()
        })
    )
  )
})

it('forwards a double slash after the label without losing the first path segment', async () => {
  const { labelled, seenPaths } = await startUpstream('127.0.0.1')
  const asset = new URL(`${labelled.href}/assets/app.js?source=a%2Fb&v=2`)

  await new Promise<void>((resolve, reject) => {
    request(asset)
      .on('response', (response) => response.on('end', resolve).resume())
      .on('error', reject)
      .end()
  })

  expect(seenPaths).toEqual(['//assets/app.js?source=a%2Fb&v=2'])
})

// Regression for #59551: the proxy passed the bracketed `[::1]` to http.request and net.connect.
describe.skipIf(!hasIpv6Loopback)('LocalhostWorktreeLabelProxy IPv6 loopback targets', () => {
  it('proxies a request', async () => {
    const { labelled, port, seenHosts } = await startUpstream('::1')

    const body = await new Promise<string>((resolve, reject) => {
      request(labelled)
        .on('response', (response) => {
          let text = ''
          response.on('data', (chunk) => (text += chunk))
          response.on('end', () => resolve(text))
        })
        .on('error', reject)
        .end()
    })

    expect(body).toBe('upstream ok')
    expect(seenHosts).toEqual([`[::1]:${port}`])
  })

  it('proxies a websocket upgrade', async () => {
    const { labelled, port, seenHosts } = await startUpstream('::1')

    const echoed = await new Promise<string>((resolve, reject) => {
      request(labelled, { connection: 'Upgrade', upgrade: 'websocket' })
        .on('upgrade', (_response, socket) => {
          socket.once('data', (chunk) => {
            socket.destroy()
            resolve(chunk.toString())
          })
          socket.write('ping')
        })
        .on('response', (response) => reject(new Error(`no upgrade, got ${response.statusCode}`)))
        .on('error', reject)
        .end()
    })

    expect(echoed).toBe('ping')
    expect(seenHosts).toEqual([`[::1]:${port}`])
  })
})
