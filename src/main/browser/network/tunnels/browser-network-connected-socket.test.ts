import type { LookupAddress } from 'node:dns'
import { createServer, Socket, type Server } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  connectNativeBrowserNetworkTarget,
  connectNativeLoopbackTarget
} from '../execution-routes/browser-network-execution-route'
import {
  connectBrowserNetworkSocket,
  openConnectedSocket
} from './browser-network-connected-socket'
import { createBrowserTunnelGuardedLookup } from './browser-network-tunnel-destination-policy'
import { BrowserNetworkTunnelClient } from './browser-network-tunnel-client'
import { BrowserNetworkTunnelSession } from './browser-network-tunnel-session'
import { BROWSER_NETWORK_TUNNEL_CONNECT_TIMEOUT_MS } from './browser-network-tunnel-stream-state'

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

type CapturedConnectOptions = {
  host?: unknown
  port?: unknown
  allowHalfOpen?: unknown
  autoSelectFamily?: unknown
  autoSelectFamilyAttemptTimeout?: unknown
  family?: unknown
  lookup?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function extractConnectOptions(firstArg: unknown): CapturedConnectOptions | null {
  const candidate = Array.isArray(firstArg) ? firstArg[0] : firstArg
  if (!isRecord(candidate)) {
    return null
  }
  return {
    host: candidate.host,
    port: candidate.port,
    allowHalfOpen: candidate.allowHalfOpen,
    autoSelectFamily: candidate.autoSelectFamily,
    autoSelectFamilyAttemptTimeout: candidate.autoSelectFamilyAttemptTimeout,
    family: candidate.family,
    lookup: candidate.lookup
  }
}

async function startEchoServer(): Promise<{ server: Server; port: number }> {
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.pipe(socket)
  })
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('Echo server did not bind a TCP port'))
        return
      }
      resolve(address.port)
    })
  })
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) {
          socket.destroy()
        }
        server.close(() => resolve())
      })
  )
  return { server, port }
}

function createConnectedTunnelPair(
  connectTarget: (target: { host: string; port: number }) => Socket
) {
  let session: BrowserNetworkTunnelSession | undefined
  const client = new BrowserNetworkTunnelClient({
    tunnelGeneration: 1,
    sendBinary: (bytes) => {
      queueMicrotask(() => session?.handleBinary(bytes))
      return true
    },
    onClosed: () => {}
  })
  session = new BrowserNetworkTunnelSession({
    tunnelGeneration: 1,
    connect: connectTarget,
    sendBinary: (bytes) => {
      queueMicrotask(() => client.handleBinary(bytes))
      return true
    },
    onClose: () => {}
  })
  cleanups.push(() => {
    client.close(new Error('test_cleanup'))
    session?.close()
  })
  return { client, session }
}

describe('browser network tunnel direct TCP Happy Eyeballs timeout', () => {
  it('configures a 1000ms autoSelectFamilyAttemptTimeout on native, guarded, loopback, and proxy-transport dials', async () => {
    const { port } = await startEchoServer()
    const captured: CapturedConnectOptions[] = []
    const originalConnect = Socket.prototype.connect
    vi.spyOn(Socket.prototype, 'connect').mockImplementation(function (
      this: Socket,
      ...args: unknown[]
    ) {
      const options = extractConnectOptions(args[0])
      if (options) {
        captured.push(options)
      }
      return Reflect.apply(originalConnect, this, args)
    })

    const waitAndClose = (socket: {
      on: (event: 'connect' | 'error', listener: (...args: never[]) => void) => unknown
      destroy: () => unknown
    }) =>
      new Promise<void>((resolve, reject) => {
        socket.on('connect', () => {
          socket.destroy()
          resolve()
        })
        socket.on('error', (error: Error) => reject(error))
      })

    await waitAndClose(connectNativeBrowserNetworkTarget({ host: '127.0.0.1', port }, {}))
    await waitAndClose(
      connectNativeBrowserNetworkTarget(
        { host: '127.0.0.1', port },
        { ORCA_BROWSER_TUNNEL_ALLOW_ALL_DESTINATIONS: '1' }
      )
    )
    await waitAndClose(connectNativeLoopbackTarget({ host: '127.0.0.1', port }, {}))
    const proxySocket = await openConnectedSocket(
      { host: '127.0.0.1', port },
      new AbortController().signal
    )
    proxySocket.destroy()

    expect(captured).toHaveLength(4)
    expect(captured[0]).toMatchObject({
      host: '127.0.0.1',
      port,
      allowHalfOpen: true,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 1000
    })
    expect(typeof captured[0]?.lookup).toBe('function')

    expect(captured[1]).toMatchObject({
      host: '127.0.0.1',
      port,
      allowHalfOpen: true,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 1000
    })
    expect(captured[1]?.lookup).toBeUndefined()

    expect(captured[2]).toMatchObject({
      host: '127.0.0.1',
      port,
      allowHalfOpen: true,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 1000
    })
    expect(typeof captured[2]?.lookup).toBe('function')

    expect(captured[3]).toMatchObject({
      host: '127.0.0.1',
      port,
      allowHalfOpen: true,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 1000
    })
  })

  it('connects through the tunnel when IPv6 is unreachable and IPv4 handshake takes 350ms instead of aborting at 250ms', async () => {
    const { port } = await startEchoServer()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    const originalConnect = Socket.prototype.connect
    vi.spyOn(Socket.prototype, 'connect').mockImplementation(function (
      this: Socket,
      ...args: unknown[]
    ) {
      const options = extractConnectOptions(args[0])
      if (options?.host !== 'slow-sso.test') {
        return Reflect.apply(originalConnect, this, args)
      }
      // Replicate Node 24's 250ms default Happy Eyeballs per-address attempt timeout.
      const attemptTimeoutMs =
        typeof options.autoSelectFamilyAttemptTimeout === 'number'
          ? options.autoSelectFamilyAttemptTimeout
          : 250
      const ipv4HandshakeDelayMs = 350
      let settled = false
      const attemptTimer = setTimeout(() => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(handshakeTimer)
        const ipv6Error: NodeJS.ErrnoException = new Error('connect ENETUNREACH ::1')
        ipv6Error.code = 'ENETUNREACH'
        const ipv4Error: NodeJS.ErrnoException = new Error('connect ETIMEDOUT 127.0.0.1')
        ipv4Error.code = 'ETIMEDOUT'
        this.destroy(new AggregateError([ipv6Error, ipv4Error], 'All address attempts failed'))
      }, attemptTimeoutMs)
      const handshakeTimer = setTimeout(() => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(attemptTimer)
        Reflect.apply(originalConnect, this, [{ host: '127.0.0.1', port, allowHalfOpen: true }])
      }, ipv4HandshakeDelayMs)
      this.once('close', () => {
        settled = true
        clearTimeout(attemptTimer)
        clearTimeout(handshakeTimer)
      })
      return this
    })

    const { client } = createConnectedTunnelPair((target) => {
      const socket = connectNativeBrowserNetworkTarget(target, {
        ORCA_BROWSER_TUNNEL_ALLOW_ALL_DESTINATIONS: '1'
      })
      if (!(socket instanceof Socket)) {
        throw new Error('Expected a direct TCP Socket for native dial')
      }
      return socket
    })

    const openPromise = client.open({ host: 'slow-sso.test', port })
    await Promise.resolve()
    await Promise.resolve()
    vi.advanceTimersByTime(350)

    const duplex = await openPromise
    const echoed = await new Promise<string>((resolve, reject) => {
      duplex.once('data', (chunk: Buffer) => resolve(chunk.toString('utf8')))
      duplex.once('error', reject)
      duplex.write('hello-sso')
    })
    expect(echoed).toBe('hello-sso')
    duplex.destroy()
  })

  it('destroys the socket and rejects when openConnectedSocket signal aborts, and cleans up on tunnel connect timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const abortedController = new AbortController()
    abortedController.abort()
    await expect(
      openConnectedSocket({ host: '127.0.0.1', port: 443 }, abortedController.signal)
    ).rejects.toThrow('browser_tunnel_proxy_connect_abandoned')

    const createdSockets: Socket[] = []
    vi.spyOn(Socket.prototype, 'connect').mockImplementation(function (this: Socket) {
      createdSockets.push(this)
      return this
    })

    const inFlightController = new AbortController()
    const pendingProxy = openConnectedSocket(
      { host: 'proxy.internal', port: 8080 },
      inFlightController.signal
    )
    inFlightController.abort()
    await expect(pendingProxy).rejects.toThrow('browser_tunnel_proxy_connect_abandoned')
    expect(createdSockets[0]?.destroyed).toBe(true)

    const { client } = createConnectedTunnelPair((target) => {
      const socket = connectNativeBrowserNetworkTarget(target, {
        ORCA_BROWSER_TUNNEL_ALLOW_ALL_DESTINATIONS: '1'
      })
      if (!(socket instanceof Socket)) {
        throw new Error('Expected a direct TCP Socket for native dial')
      }
      return socket
    })
    const stalled = client.open({ host: 'stalled.test', port: 443 })
    const rejection = expect(stalled).rejects.toThrow('destination connect timed out')
    await Promise.resolve()
    await Promise.resolve()
    vi.advanceTimersByTime(BROWSER_NETWORK_TUNNEL_CONNECT_TIMEOUT_MS)
    await rejection
    expect(createdSockets[1]?.destroyed).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clamps autoSelectFamilyAttemptTimeout to connectTimeoutMs and >= 10ms, and respects forced family', () => {
    const captured: CapturedConnectOptions[] = []
    vi.spyOn(Socket.prototype, 'connect').mockImplementation(function (
      this: Socket,
      ...args: unknown[]
    ) {
      const options = extractConnectOptions(args[0])
      if (options) {
        captured.push(options)
      }
      return this
    })

    connectBrowserNetworkSocket(
      { host: 'example.test', port: 443 },
      { connectTimeoutMs: 400 }
    ).destroy()
    connectBrowserNetworkSocket(
      { host: 'example.test', port: 443 },
      { connectTimeoutMs: 5 }
    ).destroy()
    connectBrowserNetworkSocket(
      { host: 'example.test', port: 443 },
      { autoSelectFamilyAttemptTimeout: 5 }
    ).destroy()
    connectBrowserNetworkSocket({ host: 'example.test', port: 443 }, { family: 4 }).destroy()

    expect(captured).toHaveLength(4)
    expect(captured[0]).toMatchObject({
      allowHalfOpen: true,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 400
    })
    expect(captured[1]).toMatchObject({
      allowHalfOpen: true,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 10
    })
    expect(captured[2]).toMatchObject({
      allowHalfOpen: true,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 10
    })
    expect(captured[3]).toMatchObject({
      allowHalfOpen: true,
      family: 4,
      autoSelectFamily: false
    })
    expect(captured[3]?.autoSelectFamilyAttemptTimeout).toBeUndefined()
  })

  it('fails over from unreachable IPv6 to loopback IPv4 through guarded lookup with all:true on real sockets', async () => {
    const { port } = await startEchoServer()
    const lookupOptionsSeen: boolean[] = []
    const blockedReasons: string[] = []
    const guardedLookup = createBrowserTunnelGuardedLookup(
      port,
      (reason) => blockedReasons.push(reason),
      (_host, options, callback) => {
        lookupOptionsSeen.push(Boolean(options.all))
        const answers: LookupAddress[] = [
          { address: '169.254.169.254', family: 4 },
          { address: '::1', family: 6 },
          { address: '127.0.0.1', family: 4 }
        ]
        callback(null, answers)
      }
    )

    const { client } = createConnectedTunnelPair((target) =>
      connectBrowserNetworkSocket(target, { lookup: guardedLookup })
    )
    const duplex = await client.open({ host: 'dual-stack.test', port })
    const echoed = await new Promise<string>((resolve, reject) => {
      duplex.once('data', (chunk: Buffer) => resolve(chunk.toString('utf8')))
      duplex.once('error', reject)
      duplex.write('dual-stack-ok')
    })
    expect(echoed).toBe('dual-stack-ok')
    expect(lookupOptionsSeen).toEqual([true])
    expect(blockedReasons).toEqual([])
    duplex.destroy()
  })
})
