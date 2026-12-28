import { createServer, type Server, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { GrowingByteBuffer } from '@orca/process-host/growing-byte-buffer'
import { startSshOperationTimeout } from '../../../ssh/connection/ssh-connection-timing'
import { BROWSER_NETWORK_TUNNEL_MAX_STREAMS } from './browser-network-tunnel-stream-state'
import { pipeUpstreamToClient } from './remote-browser-socks-upstream'
import { reserveBrowserTunnelOrcaListenerPort } from './browser-network-tunnel-destination-policy'
import {
  assertSocksClientOwnerLookup,
  createSocksClientAdmission,
  holdSocksClientOwnerLookup
} from './remote-browser-socks-client-owner'
import { parseSocksRequest, SOCKS_VERSION } from './remote-browser-socks-request'

const SOCKS_NO_AUTH = 0
const SOCKS_CONNECT = 1
const MAX_HANDSHAKE_BYTES = 2048
const MAX_PENDING_UPSTREAM_BYTES = 256 * 1024
const HANDSHAKE_TIMEOUT_MS = 10_000
const SUCCESS_RESPONSE = new Uint8Array([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])

export type RemoteBrowserNetworkTarget = {
  host: string
  port: number
}

type RemoteBrowserSocksServerOptions = {
  open: (
    target: RemoteBrowserNetworkTarget,
    trackLogin: (elapsedMs: () => number) => void,
    signal: AbortSignal
  ) => Promise<Duplex>
}

export class RemoteBrowserSocksServer {
  private readonly open: RemoteBrowserSocksServerOptions['open']
  private readonly server: Server
  private readonly clients = new Set<Socket>()
  private listenPromise: Promise<{ host: string; port: number }> | null = null
  private closePromise: Promise<void> | null = null
  private state: 'idle' | 'starting' | 'listening' | 'closing' | 'closed' = 'idle'
  private releaseTunnelReservation = (): void => {}
  private releaseOwnerLookup = (): void => {}
  private readonly admitClient = createSocksClientAdmission()

  constructor(options: RemoteBrowserSocksServerOptions) {
    this.open = options.open
    this.server = createServer((socket) => this.accept(socket))
    this.server.maxConnections = BROWSER_NETWORK_TUNNEL_MAX_STREAMS
  }

  listen(): Promise<{ host: string; port: number }> {
    if (this.state === 'closing' || this.state === 'closed') {
      return Promise.reject(new Error('Browser SOCKS server is closed'))
    }
    if (this.listenPromise) {
      return this.listenPromise
    }
    this.state = 'starting'
    this.listenPromise = assertSocksClientOwnerLookup('browser SOCKS listener').then(
      // A close() during the check must not leave a listener behind.
      () =>
        this.state === 'starting'
          ? this.bind()
          : Promise.reject(new Error('Browser SOCKS server is closed')),
      (error: unknown) => {
        this.state = 'closed'
        throw error
      }
    )
    return this.listenPromise
  }

  private bind(): Promise<{ host: string; port: number }> {
    return new Promise((resolve, reject) => {
      const onError = (error: Error): void => {
        this.state = 'closed'
        this.releaseOwnerLookup()
        reject(error)
      }
      this.server.once('error', onError)
      // Held before the first connection can arrive; closeServer releases it.
      this.releaseOwnerLookup = holdSocksClientOwnerLookup()
      this.server.listen(0, '127.0.0.1', () => {
        this.server.off('error', onError)
        const address = this.server.address()
        if (!address || typeof address === 'string') {
          reject(new Error('Browser SOCKS server did not bind a TCP address'))
          return
        }
        if (this.state === 'starting') {
          this.state = 'listening'
        }
        // Unauthenticated SOCKS on loopback must not be chained through another client's tunnel.
        this.releaseTunnelReservation = reserveBrowserTunnelOrcaListenerPort(address.port)
        resolve({ host: '127.0.0.1', port: address.port })
      })
    })
  }

  async close(): Promise<void> {
    if (this.closePromise) {
      return this.closePromise
    }
    this.state = 'closing'
    this.closePromise = this.closeServer()
    return this.closePromise
  }

  private async closeServer(): Promise<void> {
    if (this.listenPromise) {
      await this.listenPromise.catch(() => undefined)
    }
    try {
      for (const socket of this.clients) {
        socket.destroy()
      }
      this.clients.clear()
      if (!this.server.listening) {
        this.state = 'closed'
        return
      }
      await new Promise<void>((resolve, reject) => {
        this.server.close((error) => (error ? reject(error) : resolve()))
      })
      this.state = 'closed'
    } finally {
      this.releaseTunnelReservation()
      this.releaseOwnerLookup()
    }
  }

  private accept(socket: Socket): void {
    this.clients.add(socket)
    const forget = (): void => {
      this.clients.delete(socket)
    }
    socket.once('error', forget)
    socket.once('close', forget)
    this.admitClient(socket, () => this.serveHandshake(socket))
  }

  private serveHandshake(socket: Socket): void {
    let phase: 'greeting' | 'request' | 'opening' | 'connected' | 'closed' = 'greeting'
    let buffered = Buffer.alloc(0)
    const pendingUpstream = new GrowingByteBuffer()
    const opening = new AbortController()
    // Only time spent waiting for this request's credentials extends the
    // deadline. The greeting and ordinary route probes still get ten seconds.
    let loginTime: (() => number) | undefined
    const cancelTimeout = startSshOperationTimeout(
      () => {
        opening.abort()
        socket.destroy()
      },
      HANDSHAKE_TIMEOUT_MS,
      () => loginTime?.() ?? 0
    )
    const trackLogin = (elapsedMs: () => number): void => {
      loginTime = elapsedMs
    }
    const cleanup = (): void => {
      phase = 'closed'
      opening.abort()
      loginTime = undefined
      cancelTimeout()
      buffered = Buffer.alloc(0)
      pendingUpstream.clear()
      this.clients.delete(socket)
    }
    const finishFailure = (reply: Uint8Array): void => {
      if (phase === 'closed') {
        return
      }
      phase = 'closed'
      opening.abort()
      loginTime = undefined
      cancelTimeout()
      buffered = Buffer.alloc(0)
      pendingUpstream.clear()
      socket.pause()
      socket.end(reply, () => socket.destroy())
    }
    const fail = (replyCode: number): void => finishFailure(socksReply(replyCode))
    const onData = (chunk: Buffer): void => {
      if (phase === 'closed' || phase === 'connected') {
        return
      }
      if (phase === 'opening') {
        if (pendingUpstream.byteLength + chunk.byteLength > MAX_PENDING_UPSTREAM_BYTES) {
          fail(1)
        } else {
          pendingUpstream.append(chunk)
        }
        return
      }
      buffered = Buffer.concat([buffered, chunk])
      if (phase === 'greeting' && buffered.byteLength > MAX_HANDSHAKE_BYTES) {
        fail(1)
        return
      }
      if (phase === 'greeting') {
        if (buffered.byteLength < 2) {
          return
        }
        const methodCount = buffered[1]!
        if (buffered.byteLength < 2 + methodCount) {
          return
        }
        if (
          buffered[0] !== SOCKS_VERSION ||
          !buffered.subarray(2, 2 + methodCount).includes(SOCKS_NO_AUTH)
        ) {
          finishFailure(new Uint8Array([SOCKS_VERSION, 0xff]))
          return
        }
        buffered = buffered.subarray(2 + methodCount)
        socket.write(new Uint8Array([SOCKS_VERSION, SOCKS_NO_AUTH]))
        phase = 'request'
      }
      if (phase !== 'request') {
        return
      }
      const parsed = parseSocksRequest(buffered)
      if (parsed === undefined) {
        if (buffered.byteLength > MAX_HANDSHAKE_BYTES) {
          fail(1)
        }
        return
      }
      if (parsed === null) {
        fail(8)
        return
      }
      buffered = buffered.subarray(parsed.consumed)
      if (buffered.byteLength > MAX_PENDING_UPSTREAM_BYTES) {
        fail(1)
        return
      }
      if (parsed.command !== SOCKS_CONNECT) {
        fail(7)
        return
      }
      phase = 'opening'
      pendingUpstream.append(buffered)
      buffered = Buffer.alloc(0)
      void Promise.resolve()
        .then(() => this.open(normalizeListenerWildcard(parsed.target), trackLogin, opening.signal))
        .then(
          (upstream) => {
            if (phase !== 'opening' || socket.destroyed) {
              upstream.destroy()
              return
            }
            phase = 'connected'
            loginTime = undefined
            cancelTimeout()
            socket.off('data', onData)
            socket.write(SUCCESS_RESPONSE)
            if (pendingUpstream.byteLength > 0) {
              upstream.write(pendingUpstream.takeBuffer())
            }
            socket.pipe(upstream)
            pipeUpstreamToClient(upstream, socket)
            upstream.once('error', () => socket.destroy())
            upstream.once('close', () => socket.destroy())
            socket.once('close', () => upstream.destroy())
          },
          () => fail(1)
        )
    }
    socket.on('data', onData)
    socket.once('error', cleanup)
    socket.once('close', cleanup)
  }
}

function normalizeListenerWildcard(target: RemoteBrowserNetworkTarget): RemoteBrowserNetworkTarget {
  if (target.host === '0.0.0.0') {
    return { ...target, host: '127.0.0.1' }
  }
  if (target.host === '::' || target.host === '0:0:0:0:0:0:0:0') {
    return { ...target, host: '::1' }
  }
  return target
}

function socksReply(code: number): Uint8Array {
  const reply = SUCCESS_RESPONSE.slice()
  reply[1] = code
  return reply
}
