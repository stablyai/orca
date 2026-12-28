// Local Unix socket/named pipe RPC: NDJSON, 1-MB frames, 512 connections, Unix mode 0600 and 30s idle timeout suspended during dispatch.
// Own per-connection cancellation and opt-in long-poll keepalives.
import { createServer, type Server, type Socket } from 'node:net'
import { Buffer } from 'node:buffer'
import { chmodSync, existsSync, rmSync } from 'node:fs'
import type { RpcMessageContext, RpcTransport } from '../transport'
import type { RpcBinarySender } from './rpc-binary-sender'
import { MAX_LOCAL_RUNTIME_RPC_MESSAGE_BYTES } from '../../../../shared/remote-runtime/rpc/local-runtime-rpc-limits'

const RUNTIME_RPC_SOCKET_IDLE_TIMEOUT_MS = 30_000
// Drop non-critical streaming binary frames when the local socket buffer backs up.
const UNIX_STREAM_BINARY_HIGH_WATER_BYTES = 512 * 1024
// Disconnect stalled local JSON stream subscribers before buffered frames grow unboundedly.
const UNIX_STREAM_JSON_HIGH_WATER_BYTES = 4 * 1024 * 1024
// Each CLI wait holds its own connection, so leave room for new calls beside a waiting fleet.
const MAX_RUNTIME_RPC_CONNECTIONS = 512
// Cap concurrent local JSON stream subscriptions so streams cannot starve unary RPCs.
const LOCAL_STREAM_CONNECTION_HEADROOM = 32
const DEFAULT_KEEPALIVE_INTERVAL_MS = 10_000

export type UnixSocketTransportOptions = {
  endpoint: string
  kind: 'unix' | 'named-pipe'
  // Keepalive writes reset host and supporting-client idle timers; tests shorten the 10s interval.
  keepaliveIntervalMs?: number
  // Only browser-engine sidecars accept local NDJSON+base64 screencast streams.
  allowStreaming?: boolean
  // Main runtime socket accepts local NDJSON JSON streaming subscriptions (e.g. agentSession.subscribe).
  allowJsonStreaming?: boolean
}

type MessageHandler = (
  msg: string,
  reply: (response: string) => void,
  context?: RpcMessageContext
) => void | Promise<void>

export class UnixSocketTransport implements RpcTransport {
  private readonly endpoint: string
  private readonly kind: 'unix' | 'named-pipe'
  private readonly keepaliveIntervalMs: number
  private readonly allowStreaming: boolean
  private readonly allowJsonStreaming: boolean
  private server: Server | null = null
  private messageHandler: MessageHandler | null = null
  private readonly activeSockets = new Set<Socket>()
  private activeJsonStreams = 0
  private nextConnectionSeq = 0

  activeJsonStreamCount(): number {
    return this.activeJsonStreams
  }

  constructor({
    endpoint,
    kind,
    keepaliveIntervalMs,
    allowStreaming,
    allowJsonStreaming
  }: UnixSocketTransportOptions) {
    this.endpoint = endpoint
    this.kind = kind
    this.keepaliveIntervalMs = keepaliveIntervalMs ?? DEFAULT_KEEPALIVE_INTERVAL_MS
    this.allowStreaming = allowStreaming === true
    this.allowJsonStreaming = allowJsonStreaming === true
  }

  onMessage(handler: MessageHandler): void {
    this.messageHandler = handler
  }

  async start(): Promise<void> {
    if (this.server) {
      return
    }

    if (this.kind === 'unix' && existsSync(this.endpoint)) {
      rmSync(this.endpoint, { force: true })
    }

    const server = createServer((socket) => {
      this.handleConnection(socket)
    })
    server.maxConnections = MAX_RUNTIME_RPC_CONNECTIONS

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.endpoint, () => {
        server.off('error', reject)
        resolve()
      })
    })
    // Without a listener, a failed accept (EMFILE) would crash the runtime.
    server.on('error', (error) => {
      console.warn('[unix-socket-transport] accept failed:', error)
    })

    if (this.kind === 'unix') {
      chmodSync(this.endpoint, 0o600)
    }

    this.server = server
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    if (!server) {
      return
    }
    const closePromise = new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error)
          return
        }
        resolve()
      })
    })
    // server.close waits for existing sockets; long-poll keepalives must not hold shutdown open.
    for (const socket of Array.from(this.activeSockets)) {
      socket.destroy()
    }
    await closePromise
    if (this.kind === 'unix' && existsSync(this.endpoint)) {
      rmSync(this.endpoint, { force: true })
    }
  }

  private handleConnection(socket: Socket): void {
    this.activeSockets.add(socket)
    const connectionId = `unix-${++this.nextConnectionSeq}`
    let buffer = ''
    let retainedBytes = 0
    let oversized = false
    // One controller per in-flight dispatch: close aborts all, but completing one must not cancel siblings.
    const inflight = new Set<() => void>()
    // Byte silence does not mean death during slow dispatch; suspend idle reap until pending work completes. Local kernel close detects dead peers.
    const rearmIdleTimer = (): void => {
      if (!socket.destroyed) {
        socket.setTimeout(inflight.size > 0 ? 0 : RUNTIME_RPC_SOCKET_IDLE_TIMEOUT_MS)
      }
    }

    socket.setEncoding('utf8')
    socket.setNoDelay(true)
    socket.setTimeout(RUNTIME_RPC_SOCKET_IDLE_TIMEOUT_MS, () => {
      socket.destroy()
    })
    socket.on('error', () => {
      socket.destroy()
    })
    socket.once('close', () => {
      for (const cleanup of inflight) {
        cleanup()
      }
      inflight.clear()
      this.activeSockets.delete(socket)
    })
    socket.on('data', (chunk: string) => {
      if (oversized) {
        return
      }
      buffer += chunk
      // setEncoding('utf8') keeps split codepoints intact, so chunk byte lengths add exactly.
      retainedBytes += Buffer.byteLength(chunk, 'utf8')
      // Bound oversized frames before they grow buffers and stall Electron main.
      if (retainedBytes > MAX_LOCAL_RUNTIME_RPC_MESSAGE_BYTES) {
        oversized = true
        this.messageHandler?.('', (response) => {
          socket.write(`${response}\n`)
          socket.end()
        })
        return
      }
      if (!chunk.includes('\n')) {
        return
      }
      let newlineIndex = buffer.indexOf('\n')
      while (newlineIndex !== -1) {
        const rawMessage = buffer.slice(0, newlineIndex).trim()
        buffer = buffer.slice(newlineIndex + 1)
        if (rawMessage) {
          this.dispatchMessage(socket, connectionId, rawMessage, inflight, rearmIdleTimer)
        }
        newlineIndex = buffer.indexOf('\n')
      }
      retainedBytes = Buffer.byteLength(buffer, 'utf8')
    })
  }

  // Only opted-in long polls arm keepalives; short RPCs pay no timer cost.
  private dispatchMessage(
    socket: Socket,
    connectionId: string,
    rawMessage: string,
    inflight: Set<() => void>,
    rearmIdleTimer: () => void
  ): void {
    const streamReq =
      (this.allowStreaming || this.allowJsonStreaming) && /"stream"\s*:\s*true/.test(rawMessage)
        ? parseStreamOptIn(rawMessage)
        : null
    const binaryStreaming =
      streamReq !== null && this.allowStreaming && rawMessage.includes('"browser.screencast"')
    const jsonStreaming = streamReq !== null && !binaryStreaming && this.allowJsonStreaming
    if (jsonStreaming && this.activeJsonStreams >= LOCAL_STREAM_CONNECTION_HEADROOM) {
      // Reserve baseline connection headroom for ordinary unary RPCs under stream load.
      const err = JSON.stringify({
        id: streamReq.id,
        ok: false,
        error: {
          code: 'too_many_streams',
          message: 'Too many active local streaming subscriptions.'
        }
      })
      if (!socket.destroyed && socket.writable) {
        socket.write(`${err}\n`)
      }
      return
    }
    const streaming = binaryStreaming || jsonStreaming
    let replied = false
    let keepaliveTimer: NodeJS.Timeout | null = null
    // Each dispatch owns abort/timer cleanup; socket close runs all without affecting already-completed siblings.
    const abortController = new AbortController()
    let cleanedUp = false
    if (jsonStreaming) {
      this.activeJsonStreams += 1
    }
    const cleanupDispatch = (abort: boolean): void => {
      if (cleanedUp) {
        return
      }
      cleanedUp = true
      if (jsonStreaming) {
        this.activeJsonStreams = Math.max(0, this.activeJsonStreams - 1)
      }
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer)
        keepaliveTimer = null
      }
      if (abort) {
        abortController.abort()
      }
      inflight.delete(abortDispatch)
      rearmIdleTimer()
    }
    const abortDispatch = (): void => cleanupDispatch(true)
    inflight.add(abortDispatch)
    rearmIdleTimer()

    const reply = (response: string): void => {
      if (!streaming) {
        if (replied) {
          return
        }
        replied = true
        cleanupDispatch(false)
      }
      if (jsonStreaming && socket.writableLength > UNIX_STREAM_JSON_HIGH_WATER_BYTES) {
        socket.destroy()
        return
      }
      if (!socket.destroyed && socket.writable) {
        socket.write(`${response}\n`)
      }
    }

    const sendBinary: RpcBinarySender = (bytes, options) => {
      if (cleanedUp || socket.destroyed || !socket.writable) {
        return false
      }
      if (
        options?.dropWhenBacklogged === true &&
        socket.writableLength > UNIX_STREAM_BINARY_HIGH_WATER_BYTES
      ) {
        return 'backlogged'
      }
      const b64 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
      socket.write(`{"ok":true,"binary":"${b64}"}\n`)
      return true
    }

    const startKeepalive = (): void => {
      if (keepaliveTimer || replied || cleanedUp) {
        return
      }
      keepaliveTimer = setInterval(() => {
        if (replied || cleanedUp || socket.destroyed || !socket.writable) {
          cleanupDispatch(socket.destroyed || !socket.writable)
          return
        }
        socket.write('{"_keepalive":true}\n')
      }, this.keepaliveIntervalMs)
      // Keepalive alone must not hold the process open.
      if (typeof keepaliveTimer.unref === 'function') {
        keepaliveTimer.unref()
      }
    }

    // Abort on JSON stream end/failure so pre-registered subscription cleanups never leak.
    const endStream = (): void => cleanupDispatch(jsonStreaming)
    const result = this.messageHandler?.(rawMessage, reply, {
      signal: abortController.signal,
      startKeepalive,
      connectionId,
      ...(streaming ? { streaming: true, endStream } : {}),
      ...(binaryStreaming ? { sendBinary } : {})
    })
    if (binaryStreaming) {
      Promise.resolve(result)
        .catch(() => {})
        .finally(endStream)
    } else if (jsonStreaming) {
      // JSON subscriptions resolve at registration and stay open until endStream() or socket close.
      Promise.resolve(result).catch(endStream)
    }
  }
}

function parseStreamOptIn(rawMessage: string): { id: string } | null {
  try {
    const parsed: unknown = JSON.parse(rawMessage)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'stream' in parsed &&
      parsed.stream === true
    ) {
      const id = 'id' in parsed && typeof parsed.id === 'string' ? parsed.id : 'unknown'
      return { id }
    }
    return null
  } catch {
    return null
  }
}
