import type { WebSocket } from 'ws'
import type { TerminalStreamFrame } from '../../../../shared/terminal/stream/terminal-stream-protocol'
import type { MobileDesktopRelay } from '../../mobile-desktop-relay/mobile-desktop-relay'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import type { ClientAdmission } from './client-admission'
import type { ClientSockets } from './client-sockets'
import { RuntimeBinaryChannels } from './runtime-binary-channels'
import { RuntimeBinaryMessageRouter } from './runtime-binary-message-router'

/** Binary frames from client sockets, handed to the stream or channel that registered for them. */
export class SocketBinaryStreams {
  private readonly router = new RuntimeBinaryMessageRouter()
  /** A channel closes like its stream's own socket would: its stream cleanups, then its handlers. */
  private readonly channels = new RuntimeBinaryChannels((connectionId) => {
    this.host.cleanupSubscriptions(connectionId)
    this.router.deleteConnection(connectionId)
  })

  constructor(
    private readonly host: {
      admission: Pick<ClientAdmission, 'isFenced' | 'noteBinaryFrame'>
      sockets: Pick<ClientSockets, 'connectionIdOf'>
      serverRelay: { readonly relay: Pick<MobileDesktopRelay, 'binaryLanes'> | null }
      cleanupSubscriptions: (connectionId: string) => void
    }
  ) {}

  readonly openChannel: RuntimeBinaryChannels['open'] = (...args) => this.channels.open(...args)

  onTerminalFrame(
    connectionId: string | undefined,
    streamId: number,
    handler: (frame: TerminalStreamFrame) => void
  ): () => void {
    return this.router.registerTerminalStream(connectionId, streamId, handler)
  }

  onRawMessage(
    connectionId: string | undefined,
    handler: (bytes: Uint8Array<ArrayBufferLike>) => void
  ): () => void {
    return this.router.registerRawMessage(connectionId, handler)
  }

  // One call's registrars, bound to its connection: the router owns the connection these attach to.
  registrarsFor(connectionId: string | undefined) {
    return {
      registerBinaryStreamHandler: (
        streamId: number,
        handler: (frame: TerminalStreamFrame) => void
      ) => this.onTerminalFrame(connectionId, streamId, handler),
      registerBinaryMessageHandler: (handler: (bytes: Uint8Array<ArrayBufferLike>) => void) =>
        this.onRawMessage(connectionId, handler),
      registerBrowserTunnelFrameHandler: (handler: (bytes: Uint8Array<ArrayBufferLike>) => void) =>
        this.router.registerBrowserTunnel(connectionId, handler)
    }
  }

  receive(
    bytes: Uint8Array<ArrayBufferLike>,
    ws: WebSocket,
    socket?: Pick<AuthenticatedMobileSocket, 'clientCapabilities'>
  ): void {
    if (this.host.admission.isFenced) {
      return
    }
    this.host.admission.noteBinaryFrame(socket, bytes)
    const connectionId = this.host.sockets.connectionIdOf(ws)
    // A paired client's relayed channel goes to its own host link, never to a stream here.
    if (connectionId && this.host.serverRelay.relay?.binaryLanes.route(connectionId, bytes)) {
      return
    }
    const routed =
      connectionId !== undefined &&
      this.channels.route(connectionId, bytes, (channelConnectionId, payload) =>
        this.router.dispatch(channelConnectionId, payload)
      )
    if (!routed) {
      this.router.dispatch(connectionId, bytes)
    }
  }

  closeChannels(connectionId: string): void {
    this.channels.closeSocket(connectionId)
  }

  dropHandlers(connectionId: string): void {
    this.router.deleteConnection(connectionId)
  }
}
