import type { Server as HttpServer } from 'node:http'
import type { Server as HttpsServer } from 'node:https'
import type { WebSocket, WebSocketServer } from 'ws'
import { DIRECT_E2EE_HANDSHAKE_DEADLINE_MS } from '#shared/remote-runtime/e2ee/paired-e2ee-handshake-deadline'
import type { RemoteRuntimeServerHeartbeat } from './remote-runtime-server-heartbeat'

// A hello needs no credential. Only eight of the listener's 512 slots may wait longer.
const MAX_EXTENDED_HANDSHAKES = 8

type WebSocketMessagePayload = string | Uint8Array<ArrayBufferLike>
export type WebSocketMessageHandler = {
  bivarianceHack(
    msg: WebSocketMessagePayload,
    reply: (response: string) => void,
    ws: WebSocket
  ): void
}['bivarianceHack']

export type WebSocketConnectionCloseHandler = (
  clientId: string | null,
  ws: WebSocket,
  hasOtherConnections: boolean
) => void

// Long-lived sockets multiplex RPC ids; message handlers own auth and dispatch.
export function attachNodeWebSocketLifecycle(args: {
  ws: WebSocket
  heartbeat: RemoteRuntimeServerHeartbeat
  preAuthTimeoutMs: number
  extendedHandshakes: Set<WebSocket>
  acceptedHello: (ws: WebSocket) => boolean
  preAuthTimers: WeakMap<WebSocket, ReturnType<typeof setTimeout>>
  clientIds: Map<WebSocket, string>
  heartbeatConnections: Set<WebSocket>
  // Read lazily so handlers registered after startup reach existing sockets.
  getMessageHandler: () => WebSocketMessageHandler | null
  getConnectionCloseHandler: () => WebSocketConnectionCloseHandler | null
}): void {
  const { ws } = args
  let finalized = false
  const onPong = (): void => args.heartbeat.notePong(ws)
  const onMessage = (data: WebSocket.RawData, isBinary: boolean): void => {
    // Every inbound frame proves life, including frames during active requests.
    args.heartbeat.noteAlive(ws)
    const message =
      typeof data === 'string' ? data : isBinary ? toBinaryPayload(data) : data.toString()
    args.getMessageHandler()?.(
      message,
      (response) => {
        // Guard writes because phones often disconnect mid-request.
        if (ws.readyState === ws.OPEN) {
          ws.send(response)
        }
      },
      ws
    )
  }
  const finalize = (): void => {
    if (finalized) {
      return
    }
    finalized = true
    ws.off('pong', onPong)
    ws.off('message', onMessage)
    ws.off('close', finalize)
    ws.off('error', onError)
    args.extendedHandshakes.delete(ws)
    clearNodeWebSocketPreAuthTimer(ws, args.preAuthTimers)
    args.heartbeatConnections.delete(ws)
    if (args.heartbeatConnections.size === 0) {
      args.heartbeat.stop()
    }
    const clientId = args.clientIds.get(ws) ?? null
    args.clientIds.delete(ws)
    const hasOtherConnections =
      clientId !== null && Array.from(args.clientIds.values()).includes(clientId)
    args.getConnectionCloseHandler()?.(clientId, ws, hasOtherConnections)
  }
  const onError = (): void => {
    // Error paths may omit close; finalize here too to release pre-auth state and connection ids.
    finalize()
    ws.close()
  }
  const deadline = performance.now() + DIRECT_E2EE_HANDSHAKE_DEADLINE_MS
  const expire = (): void => {
    if (!args.clientIds.has(ws)) {
      // Silent auto-pong clients must not hold finite mobile slots without beginning E2EE.
      // Finalize first: ws still delivers frames while closing, and a late auth must not succeed.
      finalize()
      closeThenTerminateNodeWebSocket(ws, 4002, 'E2EE handshake timeout')
    }
  }
  const preAuthTimer = setTimeout(() => {
    const remaining = deadline - performance.now()
    if (
      remaining > 0 &&
      ws.readyState === ws.OPEN &&
      args.extendedHandshakes.size < MAX_EXTENDED_HANDSHAKES &&
      args.acceptedHello(ws)
    ) {
      args.extendedHandshakes.add(ws)
      const timer = setTimeout(expire, remaining)
      timer.unref?.()
      args.preAuthTimers.set(ws, timer)
      return
    }
    expire()
  }, args.preAuthTimeoutMs)
  preAuthTimer.unref?.()
  args.preAuthTimers.set(ws, preAuthTimer)
  ws.on('pong', onPong)
  ws.on('message', onMessage)
  // Drop connection-owned state so disconnected phones leave no fit overrides.
  ws.on('close', finalize)
  ws.on('error', onError)
  // Install ownership before heartbeat ticks can see this socket.
  args.heartbeatConnections.add(ws)
  args.heartbeat.track(ws)
  args.heartbeat.noteAlive(ws)
  if (args.heartbeatConnections.size === 1) {
    // Pre-auth timeout owns unauthenticated sockets; start probes after E2EE binds identity to avoid handshake control frames.
    args.heartbeat.start(() => args.clientIds.keys())
  }
}

function toBinaryPayload(data: Exclude<WebSocket.RawData, string>): Uint8Array {
  if (Buffer.isBuffer(data)) {
    // Zero-copy view avoids cloning every inbound encrypted binary frame.
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  }
  if (Array.isArray(data)) {
    const combined = Buffer.concat(data)
    return new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength)
  }
  return new Uint8Array(data)
}

export function clearNodeWebSocketPreAuthTimer(
  ws: WebSocket,
  preAuthTimers: WeakMap<WebSocket, ReturnType<typeof setTimeout>>
): void {
  const timer = preAuthTimers.get(ws)
  if (timer) {
    clearTimeout(timer)
    preAuthTimers.delete(ws)
  }
}

export async function stopNodeWebSocketTransport(args: {
  wss: WebSocketServer | null
  httpServer: HttpServer | HttpsServer | null
  heartbeat: RemoteRuntimeServerHeartbeat
  heartbeatConnections: Set<WebSocket>
}): Promise<void> {
  args.heartbeat.stop()
  args.heartbeatConnections.clear()
  if (args.wss) {
    for (const client of args.wss.clients) {
      // Half-open phones may never ACK close, keeping httpServer.close pending.
      client.terminate()
    }
    args.wss.close()
  }
  const httpServer = args.httpServer
  if (httpServer) {
    await new Promise<void>((resolve, reject) => {
      httpServer.close((error) => {
        if (error) {
          reject(error)
          return
        }
        resolve()
      })
      // Idle static-web keep-alives can otherwise hold close open.
      httpServer.closeAllConnections()
    })
  }
}

export function rejectNodeWebSocketOverCapacity(ws: WebSocket): void {
  closeThenTerminateNodeWebSocket(ws, 1013, 'Maximum connections reached')
}

// Half-open phones may never ACK the close and would retain WS capacity; the error listener handles closing resets.
function closeThenTerminateNodeWebSocket(ws: WebSocket, code: number, reason: string): void {
  ws.on('error', () => {})
  ws.close(code, reason)
  const terminateTimer = setTimeout(() => ws.terminate(), 1_000)
  terminateTimer.unref?.()
  ws.once('close', () => clearTimeout(terminateTimer))
}
