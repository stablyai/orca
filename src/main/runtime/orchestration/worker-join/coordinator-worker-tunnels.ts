import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import { setWorkerTunnelDialer } from '../../../../shared/remote-runtime/requests/remote-runtime-tunnel-dialer'
import { setWebSocketUpgradeRoute } from '../../rpc/transports/websocket/ws-upgrade-routes'
import { TunnelMux } from './worker-tunnel-mux'
import {
  challengeMessage,
  createChallenge,
  openHello,
  sealReply,
  WORKER_TUNNEL_PATH,
  type HelloPayloadValue
} from './worker-tunnel-handshake'
import { RemoteRuntimeServerHeartbeat } from '../../rpc/transports/websocket/remote-runtime-server-heartbeat'
import { coordinatorEpoch } from './coordinator-term'

const HELLO_TIMEOUT_MS = 10_000
const HEARTBEAT_MS = 30_000
const MAX_TUNNEL_FRAME_BYTES = 2 * 1024 * 1024
const MAX_PENDING_HANDSHAKES = 32

/** What a hello earned: the tunnel to register (and the reply), or a refusal code. */
export type TunnelAdmission =
  | { ok: true; tunnelId: string; environmentId: string; credential?: string }
  | { ok: false; code: string }

export type TunnelAdmitter = (
  hello: HelloPayloadValue,
  /** Joins pair through the tunnel before they are admitted, so admission gets it early. */
  attach: (tunnelId: string) => () => void
) => Promise<TunnelAdmission>

type Coordinator = {
  enabled: () => boolean
  secretKey: () => Uint8Array | null
  admit: TunnelAdmitter
}

/** Open worker tunnels by tunnel id; the paired-host client dials through them. */
export class CoordinatorWorkerTunnels {
  private readonly tunnels = new Map<string, { mux: TunnelMux; ws: WebSocket }>()
  private readonly sockets = new Set<WebSocket>()
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_TUNNEL_FRAME_BYTES })
  private pending = 0
  // A tunnel that stops answering pings is closed, so a dead worker reads as disconnected.
  private readonly heartbeat = new RemoteRuntimeServerHeartbeat(HEARTBEAT_MS)

  constructor(private readonly coordinator: Coordinator) {}

  install(): void {
    setWorkerTunnelDialer((tunnelId) => this.dial(tunnelId))
    setWebSocketUpgradeRoute(WORKER_TUNNEL_PATH, {
      upgrade: (request, socket, head, authenticated) =>
        this.upgrade(request, socket, head, authenticated),
      closeAll: () => this.closeAll()
    })
  }

  isConnected(tunnelId: string): boolean {
    return this.tunnels.has(tunnelId)
  }

  disconnect(tunnelId: string): void {
    this.tunnels.get(tunnelId)?.ws.terminate()
    this.tunnels.delete(tunnelId)
  }

  private dial(tunnelId: string): Duplex {
    const mux = this.tunnels.get(tunnelId)?.mux
    if (!mux) {
      throw Object.assign(new Error('Worker is not connected'), { code: 'ECONNREFUSED' })
    }
    return mux.openStream()
  }

  closeAll(): void {
    for (const ws of this.sockets) {
      ws.terminate()
    }
    for (const { mux } of this.tunnels.values()) {
      mux.close()
    }
    this.tunnels.clear()
  }

  private upgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    authenticated: () => void
  ): void {
    if (!this.coordinator.enabled() || this.pending >= MAX_PENDING_HANDSHAKES) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      return
    }
    this.wss.handleUpgrade(request, socket, head, (ws) => {
      this.sockets.add(ws)
      ws.on('close', () => this.sockets.delete(ws))
      ws.on('error', () => ws.terminate())
      void this.handshake(ws, authenticated)
    })
  }

  private async handshake(ws: WebSocket, authenticated: () => void): Promise<void> {
    const secretKey = this.coordinator.secretKey()
    if (!secretKey) {
      ws.close(1013, 'unavailable')
      return
    }
    this.pending += 1
    const challenge = createChallenge()
    let text: string | null
    try {
      ws.send(challengeMessage(challenge))
      text = await firstTextMessage(ws, HELLO_TIMEOUT_MS)
    } finally {
      this.pending -= 1
    }
    const hello = text ? openHello(secretKey, challenge, text) : null
    if (!hello) {
      ws.close(4003, 'refused')
      return
    }
    const epoch = coordinatorEpoch()
    const term = epoch === undefined ? {} : { epoch }
    ws.send(sealReply(secretKey, hello.workerKey, challenge, { t: 'accepted', ...term }))
    let detach: (() => void) | null = null
    const admission = await this.coordinator
      .admit(hello.payload, (tunnelId) => {
        detach = this.attach(tunnelId, ws)
        return () => detach?.()
      })
      .catch((error: unknown): TunnelAdmission => {
        console.warn(
          '[worker-join] admission failed:',
          error instanceof Error ? error.message : error
        )
        return { ok: false, code: 'join_failed' }
      })
    if (!admission.ok) {
      ws.send(
        sealReply(secretKey, hello.workerKey, challenge, { t: 'refused', code: admission.code })
      )
      ws.close(4003, 'refused')
      return
    }
    authenticated()
    if (!detach) {
      this.attach(admission.tunnelId, ws)
    }
    ws.send(
      sealReply(secretKey, hello.workerKey, challenge, {
        t: 'welcome',
        environmentId: admission.environmentId,
        ...(admission.credential ? { credential: admission.credential } : {}),
        ...term
      })
    )
  }

  /** Routes this socket's frames into a new mux registered under the tunnel id; a newer tunnel
   *  for the same id replaces an older one. */
  private attach(tunnelId: string, ws: WebSocket): () => void {
    const mux = new TunnelMux((frame, done) => ws.send(frame, { binary: true }, done))
    // The older socket goes with its mux, so one credential never holds more than one tunnel.
    this.tunnels.get(tunnelId)?.ws.terminate()
    const tunnel = { mux, ws }
    this.tunnels.set(tunnelId, tunnel)
    this.heartbeat.start(() => [...this.tunnels.values()].map((entry) => entry.ws))
    this.heartbeat.track(ws)
    const onPong = (): void => this.heartbeat.notePong(ws)
    ws.on('pong', onPong)
    const onMessage = (data: RawData, isBinary: boolean): void => {
      this.heartbeat.noteAlive(ws)
      if (isBinary) {
        mux.receive(toBuffer(data))
      }
    }
    ws.on('message', onMessage)
    const detach = (): void => {
      ws.off('message', onMessage)
      ws.off('pong', onPong)
      mux.close()
      if (this.tunnels.get(tunnelId) === tunnel) {
        this.tunnels.delete(tunnelId)
      }
    }
    ws.once('close', detach)
    return detach
  }
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) {
    return data
  }
  return Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data)
}

function firstTextMessage(ws: WebSocket, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(null), timeoutMs)
    const onMessage = (data: RawData, isBinary: boolean): void =>
      finish(isBinary ? null : toBuffer(data).toString('utf-8'))
    const onClose = (): void => finish(null)
    function finish(value: string | null): void {
      clearTimeout(timer)
      ws.off('message', onMessage)
      ws.off('close', onClose)
      resolve(value)
    }
    ws.on('message', onMessage)
    ws.on('close', onClose)
  })
}
