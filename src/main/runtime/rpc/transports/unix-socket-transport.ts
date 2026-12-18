// Local Unix socket/named pipe RPC: NDJSON, 1-MB frames, 32 connections, Unix mode 0600 and 30s idle timeout suspended during dispatch.
// Own per-connection cancellation and opt-in long-poll keepalives (design §3.1).
import { createServer, type Server, type Socket } from 'node:net'
import { Buffer } from 'node:buffer'
import { chmodSync, existsSync, rmSync } from 'node:fs'
import type { RpcMessageContext, RpcTransport } from '../transport'
import type { RpcBinarySender } from './rpc-binary-sender'
import { MAX_LOCAL_RUNTIME_RPC_MESSAGE_BYTES } from '../../../../shared/remote-runtime/rpc/local-runtime-rpc-limits'
import { LOCAL_RUNTIME_STREAMING_METHODS } from '../../../../shared/remote-runtime/rpc/local-runtime-streaming-methods'
import { WS_OUTBOUND_DEFAULT_MAX_QUEUED_BYTES } from '../../../../shared/network/websocket/ws-outbound-backpressure-queue'

const RUNTIME_RPC_SOCKET_IDLE_TIMEOUT_MS = 30_000
// Drop non-critical streaming binary frames when the local socket buffer backs up.
const UNIX_STREAM_BINARY_HIGH_WATER_BYTES = 512 * 1024
// A failure or an end frame finishes a held stream; JSON.stringify puts id, ok and result first, so nested data cannot match.
const STREAM_OVER_PREFIX_RE =
  /^\{"id":"(?:[^"\\]|\\.)*","ok":(?:false,|true,"result":\{"type":"end"\})/
import { AGENT_WAIT_LONG_POLL_CAP } from '../server/runtime-rpc-long-poll'

// Held CLI streams get their own bounded pool, so they cannot take the short RPCs' connections.
export const HELD_STREAM_CAP = 32
// 32 baseline connections (16 shared long polls + 16 short RPCs) plus the agent-wait and held-stream pools.
export const MAX_RUNTIME_RPC_CONNECTIONS = 32 + AGENT_WAIT_LONG_POLL_CAP + HELD_STREAM_CAP
const DEFAULT_KEEPALIVE_INTERVAL_MS = 10_000

export type UnixSocketTransportOptions = {
  endpoint: string
  kind: 'unix' | 'named-pipe'
  // Keepalive writes reset host and supporting-client idle timers; tests shorten the 10s interval.
  keepaliveIntervalMs?: number
  // Only browser-engine sidecars accept local NDJSON+base64 screencast streams.
  allowStreaming?: boolean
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
  private server: Server | null = null
  private messageHandler: MessageHandler | null = null
  private readonly activeSockets = new Set<Socket>()
  private heldStreams = 0
  private nextConnectionSeq = 0

  constructor({ endpoint, kind, keepaliveIntervalMs, allowStreaming }: UnixSocketTransportOptions) {
    this.endpoint = endpoint
    this.kind = kind
    this.keepaliveIntervalMs = keepaliveIntervalMs ?? DEFAULT_KEEPALIVE_INTERVAL_MS
    this.allowStreaming = allowStreaming === true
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

  // Only opted-in long polls arm keepalives; short RPCs pay no timer cost (design §3.1).
  private dispatchMessage(
    socket: Socket,
    connectionId: string,
    rawMessage: string,
    inflight: Set<() => void>,
    rearmIdleTimer: () => void
  ): void {
    const opt = /"stream"\s*:\s*true/.test(rawMessage) ? streamOptIn(rawMessage) : null
    // A CLI stream lives until its socket closes, so its abort must outlast the handler's return.
    const heldUntilClose = opt !== null && LOCAL_RUNTIME_STREAMING_METHODS.has(opt.method)
    const streaming =
      heldUntilClose || (this.allowStreaming && opt?.method === 'browser.screencast')
    if (heldUntilClose && this.heldStreams >= HELD_STREAM_CAP) {
      const error = {
        code: 'runtime_busy',
        message: 'Too many attached streams are open; detach one and retry.'
      }
      socket.write(`${JSON.stringify({ id: opt?.id, ok: false, error })}\n`)
      return
    }
    let replied = false
    let keepaliveTimer: NodeJS.Timeout | null = null
    // Each dispatch owns abort/timer cleanup; socket close runs all without affecting already-completed siblings.
    const abortController = new AbortController()
    let cleanedUp = false
    const cleanupDispatch = (abort: boolean): void => {
      if (cleanedUp) {
        return
      }
      cleanedUp = true
      if (heldUntilClose) {
        this.heldStreams -= 1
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
    if (heldUntilClose) {
      this.heldStreams += 1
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
      // A held stream that was refused or overflowed sends nothing more.
      if (socket.destroyed || !socket.writable || (heldUntilClose && cleanedUp)) {
        return
      }
      if (heldUntilClose && socket.writableLength > WS_OUTBOUND_DEFAULT_MAX_QUEUED_BYTES) {
        // Same bound and outcome as a WebSocket reply queue: end the stream loudly so the client resyncs.
        const error = {
          code: 'runtime_unavailable',
          message: 'This stream fell too far behind its reader and was ended. Reattach to resync.'
        }
        socket.write(`${JSON.stringify({ id: opt?.id, ok: false, error })}\n`)
        cleanupDispatch(true)
        return
      }
      socket.write(`${response}\n`)
      // A refused or ended subscription is over: free its idle timer and abort like a finished unary call.
      if (heldUntilClose && STREAM_OVER_PREFIX_RE.test(response)) {
        cleanupDispatch(true)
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

    const result = this.messageHandler?.(rawMessage, reply, {
      signal: abortController.signal,
      startKeepalive,
      connectionId,
      ...(streaming ? { sendBinary } : {})
    })
    if (streaming && !heldUntilClose) {
      Promise.resolve(result)
        .catch(() => {})
        .finally(() => cleanupDispatch(false))
    }
  }
}

function streamOptIn(rawMessage: string): { method: string; id: string } | null {
  try {
    const parsed: unknown = JSON.parse(rawMessage)
    return typeof parsed === 'object' &&
      parsed !== null &&
      'stream' in parsed &&
      parsed.stream === true &&
      'method' in parsed &&
      typeof parsed.method === 'string'
      ? {
          method: parsed.method,
          id: 'id' in parsed && typeof parsed.id === 'string' ? parsed.id : 'unknown'
        }
      : null
  } catch {
    return null
  }
}
