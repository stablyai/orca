import type WebSocket from 'ws'
import type { RawData } from 'ws'
import { forEachWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { createEnvProxiedWebSocket } from '../../../../shared/network/websocket/env-proxy-websocket-agent'
import type { RpcTransport } from '../transport'
import { relayWebSocketOrigin } from './relay-websocket-origin'
import type {
  MobileSocketTransport,
  MobileSocketTransportMetadata
} from '../mobile/mobile-socket-wiring'

const MAX_RELAY_MESSAGE_BYTES = 1024 * 1024
// Terminate normally closes next tick; cap slow teardown at 5s so dead sockets cannot block stop or quit.
export const RELAY_SOCKET_CLOSE_TIMEOUT_MS = 5_000
const RELAY_SOCKET_CLOSE_WAIT_CONCURRENCY = 32

type RelayMessagePayload = string | Uint8Array<ArrayBufferLike>

export type RelayConnectionOpen = {
  connId: string
  connTicket: string
  kind: 'invite' | 'resume'
  relayDeviceId: string
  attachDeadlineMs: number
}

type CloudRelayTransportOptions = {
  cellUrl: string
  relayHostId: string
  generation: number
  createSocket?: (url: string) => WebSocket
  onConnectionClosed?: (connectionId: string) => void
  /**
   * Once per data socket, when its attach ends: how long this host's dial took to reach the cell
   * (WS open, null if never), and whether the relay's first frame arrived. The owner decides what
   * is path evidence; a close or deadline after open is usually phone behaviour.
   */
  onDataDialSettled?: (
    connectionId: string,
    openedAfterMs: number | null,
    attached: boolean
  ) => void
}

export class CloudRelayTransport implements RpcTransport, MobileSocketTransport {
  private cellWebSocketOrigin: string
  private readonly relayHostId: string
  private generation: number
  private readonly createSocket: (url: string) => WebSocket
  private readonly onConnectionClosed: ((connectionId: string) => void) | undefined
  private readonly onDataDialSettled: CloudRelayTransportOptions['onDataDialSettled']
  private readonly socketsByConnectionId = new Map<string, WebSocket>()
  private readonly metadataBySocket = new Map<WebSocket, MobileSocketTransportMetadata>()
  private readonly clientIds = new Map<WebSocket, string>()
  private readonly detachListenersBySocket = new Map<WebSocket, () => void>()
  private readonly closeWaitsBySocket = new Map<WebSocket, Promise<void>>()
  private messageHandler: Parameters<MobileSocketTransport['onMessage']>[0] | null = null
  private closeHandler: Parameters<MobileSocketTransport['onConnectionClose']>[0] | null = null
  private stopped = false

  constructor(options: CloudRelayTransportOptions) {
    this.cellWebSocketOrigin = relayWebSocketOrigin(options.cellUrl)
    this.relayHostId = options.relayHostId
    this.generation = options.generation
    this.onConnectionClosed = options.onConnectionClosed
    this.onDataDialSettled = options.onDataDialSettled
    this.createSocket =
      options.createSocket ??
      ((url) =>
        createEnvProxiedWebSocket(url, {
          perMessageDeflate: false,
          maxPayload: MAX_RELAY_MESSAGE_BYTES
        }))
  }

  onMessage(handler: Parameters<MobileSocketTransport['onMessage']>[0]): void {
    this.messageHandler = handler
  }

  onConnectionClose(handler: Parameters<MobileSocketTransport['onConnectionClose']>[0]): void {
    this.closeHandler = handler
  }

  metadataFor(ws: WebSocket): MobileSocketTransportMetadata {
    const metadata = this.metadataBySocket.get(ws)
    if (!metadata) {
      throw new Error('unknown_relay_socket')
    }
    return metadata
  }

  setClientId(ws: WebSocket, clientId: string): void {
    if (this.metadataBySocket.has(ws)) {
      this.clientIds.set(ws, clientId)
    }
  }

  setGeneration(generation: number): void {
    if (generation === this.generation) {
      return
    }
    if (
      this.socketsByConnectionId.size > 0 ||
      !Number.isSafeInteger(generation) ||
      generation <= 0
    ) {
      throw new Error('invalid_relay_generation_transition')
    }
    this.generation = generation
  }

  /** New data dials follow the control's path; open data sockets stay where they are. */
  setDataOrigin(cellUrl: string): void {
    this.cellWebSocketOrigin = relayWebSocketOrigin(cellUrl)
  }

  hasConnection(connectionId: string): boolean {
    return this.socketsByConnectionId.has(connectionId)
  }

  terminateClientConnections(clientId: string): number {
    const sockets = Array.from(this.clientIds.entries())
      .filter(([, candidate]) => candidate === clientId)
      .map(([socket]) => socket)
    for (const socket of sockets) {
      void this.terminateWithinCloseDeadline(socket)
    }
    return sockets.length
  }

  async start(): Promise<void> {
    this.stopped = false
  }

  async stop(): Promise<void> {
    this.stopped = true
    const sockets = [...this.metadataBySocket.keys()]
    await forEachWithConcurrency(sockets, RELAY_SOCKET_CLOSE_WAIT_CONCURRENCY, (socket) =>
      this.terminateWithinCloseDeadline(socket)
    )
  }

  async openConnection(connection: RelayConnectionOpen): Promise<void> {
    if (this.stopped) {
      throw new Error('relay_transport_stopped')
    }
    if (this.socketsByConnectionId.has(connection.connId)) {
      return
    }
    const url = `${this.cellWebSocketOrigin}/v1/host/data/${encodeURIComponent(connection.connId)}`
    const socket = this.createSocket(url)
    const metadata: MobileSocketTransportMetadata = {
      transport: 'relay',
      relayHostId: this.relayHostId,
      relayDeviceId: connection.relayDeviceId,
      basisConnId: connection.connId,
      credentialKind: connection.kind
    }
    this.socketsByConnectionId.set(connection.connId, socket)
    this.metadataBySocket.set(socket, metadata)

    await new Promise<void>((resolve, reject) => {
      let opened = false
      let attached = false
      let finalized = false
      const dialStartedAt = Date.now()
      let openedAfterMs: number | null = null
      const deadline = setTimeout(() => {
        socket.terminate()
        // Expired attaches are unusable; release even if terminate never emits close.
        finalize()
        this.quarantineDetachedSocket(socket)
        if (!opened) {
          reject(new Error('relay_host_data_attach_timeout'))
        }
      }, connection.attachDeadlineMs)
      const finalize = (): void => {
        if (finalized) {
          return
        }
        finalized = true
        clearTimeout(deadline)
        // Every path that ends an attach without a first frame (deadline, error, close) lands here.
        if (!attached) {
          this.onDataDialSettled?.(connection.connId, openedAfterMs, false)
        }
        this.finalizeConnection(connection.connId, socket)
      }
      const onMessage = (raw: RawData, isBinary: boolean): void => {
        if (this.stopped || finalized) {
          return
        }
        if (!attached) {
          attached = true
          clearTimeout(deadline)
          this.onDataDialSettled?.(connection.connId, openedAfterMs, true)
        }
        const message: RelayMessagePayload = isBinary
          ? Buffer.isBuffer(raw)
            ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
            : Array.isArray(raw)
              ? Buffer.concat(raw)
              : new Uint8Array(raw)
          : raw.toString()
        this.messageHandler?.(
          message,
          (response) => {
            if (!this.stopped && !finalized && socket.readyState === socket.OPEN) {
              socket.send(response)
            }
          },
          socket
        )
      }
      const onOpen = (): void => {
        opened = true
        openedAfterMs = Date.now() - dialStartedAt
        const networkSocket = (
          socket as unknown as { _socket?: { setNoDelay(value: boolean): void } }
        )._socket
        networkSocket?.setNoDelay(true)
        socket.send(
          JSON.stringify({
            type: 'host-data-auth',
            v: 1,
            connTicket: connection.connTicket,
            generation: this.generation
          })
        )
        resolve()
      }
      const onError = (error: Error): void => {
        if (!opened) {
          finalize()
          reject(error)
        }
      }
      this.detachListenersBySocket.set(socket, () => {
        finalized = true
        socket.off('message', onMessage)
        socket.off('open', onOpen)
        socket.off('error', onError)
        socket.off('close', finalize)
      })
      socket.on('message', onMessage)
      socket.once('open', onOpen)
      socket.once('error', onError)
      socket.once('close', finalize)
    })
  }

  private waitForClose(socket: WebSocket): Promise<void> {
    if (socket.readyState === socket.CLOSED) {
      const connectionId = this.connectionIdForSocket(socket)
      if (connectionId) {
        this.finalizeConnection(connectionId, socket)
      }
      return Promise.resolve()
    }
    // Post-sleep half-open sockets may never close; bound the wait so app quit cannot hang (#9447).
    return new Promise((resolve) => {
      const onClose = (): void => {
        clearTimeout(deadline)
        resolve()
      }
      const deadline = setTimeout(() => {
        socket.off('close', onClose)
        const connectionId = this.connectionIdForSocket(socket)
        if (connectionId) {
          this.finalizeConnection(connectionId, socket)
        }
        this.quarantineDetachedSocket(socket)
        resolve()
      }, RELAY_SOCKET_CLOSE_TIMEOUT_MS)
      socket.once('close', onClose)
      if (socket.readyState === socket.CLOSED) {
        onClose()
      }
    })
  }

  private terminateWithinCloseDeadline(socket: WebSocket): Promise<void> {
    const existing = this.closeWaitsBySocket.get(socket)
    if (existing) {
      return existing
    }
    const pending = this.waitForClose(socket)
    this.closeWaitsBySocket.set(socket, pending)
    void pending.then(() => {
      if (this.closeWaitsBySocket.get(socket) === pending) {
        this.closeWaitsBySocket.delete(socket)
      }
    })
    // Install waiter first: wrappers and test doubles may close synchronously.
    socket.terminate()
    return pending
  }

  private connectionIdForSocket(socket: WebSocket): string | undefined {
    const metadata = this.metadataBySocket.get(socket)
    return metadata?.transport === 'relay' ? metadata.basisConnId : undefined
  }

  private quarantineDetachedSocket(socket: WebSocket): void {
    if (socket.readyState === socket.CLOSED) {
      return
    }
    // Forced cleanup may precede native error/close.
    const swallowLateError = (): void => {}
    const clearQuarantine = (): void => {
      socket.off('error', swallowLateError)
      socket.off('close', clearQuarantine)
    }
    socket.on('error', swallowLateError)
    socket.once('close', clearQuarantine)
  }

  private finalizeConnection(connectionId: string, socket: WebSocket): void {
    if (this.socketsByConnectionId.get(connectionId) !== socket) {
      return
    }
    this.socketsByConnectionId.delete(connectionId)
    this.metadataBySocket.delete(socket)
    this.detachListenersBySocket.get(socket)?.()
    this.detachListenersBySocket.delete(socket)
    const clientId = this.clientIds.get(socket) ?? null
    this.clientIds.delete(socket)
    this.onConnectionClosed?.(connectionId)
    const hasOtherConnections = clientId !== null && [...this.clientIds.values()].includes(clientId)
    this.closeHandler?.(clientId, socket, hasOtherConnections)
  }
}
