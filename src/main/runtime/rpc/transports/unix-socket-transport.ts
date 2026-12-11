// Local Unix socket/named pipe RPC: NDJSON, 1-MB frames, 32 connections, Unix mode 0600 and 30s idle timeout suspended during dispatch.
// Own per-connection cancellation and opt-in long-poll keepalives (design §3.1).
import { randomUUID } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { chmodSync, existsSync, rmSync } from 'node:fs'
import type { RpcMessageContext, RpcTransport } from '../transport'
import { MAX_LOCAL_RUNTIME_RPC_MESSAGE_BYTES } from '../../../../shared/remote-runtime/rpc/local-runtime-rpc-limits'

const RUNTIME_RPC_SOCKET_IDLE_TIMEOUT_MS = 30_000
import { AGENT_WAIT_LONG_POLL_CAP } from '../server/runtime-rpc-long-poll'

// 32 baseline connections (16 shared long polls + 16 short RPCs) plus the separate agent-wait pool.
export const MAX_RUNTIME_RPC_CONNECTIONS = 32 + AGENT_WAIT_LONG_POLL_CAP
const DEFAULT_KEEPALIVE_INTERVAL_MS = 10_000

export type UnixSocketTransportOptions = {
  endpoint: string
  kind: 'unix' | 'named-pipe'
  // Keepalive writes reset host and supporting-client idle timers; tests shorten the 10s interval.
  keepaliveIntervalMs?: number
  // Runs when a connection socket closes, after its in-flight dispatches abort. The server wires
  // this to per-connection subscription cleanup so a dropped socket cannot leak its subscriptions.
  onConnectionClose?: (connectionId: string) => void
}

// A handler may reply once (unary) or many times (streaming); returning a promise keeps the
// dispatch in flight — and its abort signal live — until the promise settles.
type MessageHandler = (
  msg: string,
  reply: (response: string) => void,
  context?: RpcMessageContext
) => void | Promise<void>

export class UnixSocketTransport implements RpcTransport {
  private readonly endpoint: string
  private readonly kind: 'unix' | 'named-pipe'
  private readonly keepaliveIntervalMs: number
  private readonly onConnectionClose: ((connectionId: string) => void) | undefined
  private server: Server | null = null
  private messageHandler: MessageHandler | null = null
  private readonly activeSockets = new Set<Socket>()

  constructor({
    endpoint,
    kind,
    keepaliveIntervalMs,
    onConnectionClose
  }: UnixSocketTransportOptions) {
    this.endpoint = endpoint
    this.kind = kind
    this.keepaliveIntervalMs = keepaliveIntervalMs ?? DEFAULT_KEEPALIVE_INTERVAL_MS
    this.onConnectionClose = onConnectionClose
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
    // Streaming handlers key per-connection state (e.g. screencast subscribers); sockets must not share it.
    const connectionId = `unix:${randomUUID()}`
    let buffer = ''
    let retainedBytes = 0
    let oversized = false
    // One controller per in-flight dispatch: close aborts all, but completing one must not cancel siblings.
    const inflight = new Set<() => void>()
    // A write backlog belongs to the connection: drop-on-backlog streaming senders skip frames
    // instead of piling them onto a slow peer's kernel buffer.
    const writeState = { backlogged: false }
    socket.on('drain', () => {
      writeState.backlogged = false
    })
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
      // Abort alone leaves per-connection subscriptions registered; the server cleans them up here.
      this.onConnectionClose?.(connectionId)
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
          this.dispatchMessage(
            socket,
            rawMessage,
            inflight,
            rearmIdleTimer,
            writeState,
            connectionId
          )
        }
        newlineIndex = buffer.indexOf('\n')
      }
      retainedBytes = Buffer.byteLength(buffer, 'utf8')
    })
  }

  // Only opted-in long polls arm keepalives; short RPCs pay no timer cost (design §3.1).
  private dispatchMessage(
    socket: Socket,
    rawMessage: string,
    inflight: Set<() => void>,
    rearmIdleTimer: () => void,
    writeState: { backlogged: boolean },
    connectionId: string
  ): void {
    let keepaliveTimer: NodeJS.Timeout | null = null
    // Each dispatch owns abort/timer cleanup; socket close runs all without affecting already-completed siblings.
    const abortController = new AbortController()
    let cleanedUp = false
    const cleanupDispatch = (abort: boolean): void => {
      if (cleanedUp) {
        return
      }
      cleanedUp = true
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

    // Streaming handlers reply once per event; the dispatch ends when the handler's promise
    // settles, so a slow stream keeps its abort signal and suspended idle timer for its whole life.
    // Void handlers keep the original one-shot unary semantics: their first reply completes them.
    // The one-shot cleanup defers a microtask because a streaming handler's synchronous emits run
    // before we can tell the handler returned a promise.
    let promiseMode = false
    const reply = (response: string): void => {
      if (cleanedUp) {
        return
      }
      if (!promiseMode) {
        queueMicrotask(() => {
          if (!promiseMode) {
            cleanupDispatch(false)
          }
        })
      }
      if (!socket.destroyed && socket.writable) {
        socket.write(`${response}\n`)
      }
    }

    const startKeepalive = (): void => {
      if (keepaliveTimer || cleanedUp) {
        return
      }
      keepaliveTimer = setInterval(() => {
        if (cleanedUp || socket.destroyed || !socket.writable) {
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

    const context: RpcMessageContext = {
      signal: abortController.signal,
      startKeepalive,
      connectionId,
      // Binary frames ride as base64 NDJSON lines; a backlogged connection drops drop-when-
      // backlogged frames instead of buffering them without bound.
      sendBinary: (bytes, options) => {
        if (socket.destroyed || !socket.writable) {
          return false
        }
        if (options?.dropWhenBacklogged && writeState.backlogged) {
          return 'backlogged'
        }
        const accepted = socket.write(
          `${JSON.stringify({ ok: true, binary: Buffer.from(bytes).toString('base64') })}\n`
        )
        if (!accepted) {
          writeState.backlogged = true
        }
        return true
      }
    }
    const result = this.messageHandler?.(rawMessage, reply, context)
    if (result instanceof Promise) {
      promiseMode = true
      result.then(
        // A streaming dispatch outlives its handler's return: a subscribe handler registers its
        // callbacks and returns, so only the socket close ends it (matching WebSocket streams).
        () => {
          if (!context.streaming) {
            cleanupDispatch(false)
          }
        },
        () => cleanupDispatch(false)
      )
    }
  }
}
