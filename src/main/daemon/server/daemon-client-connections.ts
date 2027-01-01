import { daemonHelloResizeModel } from '../protocol/daemon-history-replay-pty'
import type { Socket } from 'node:net'
import { StringDecoder } from 'node:string_decoder'
import { isDaemonRequestFrame, isHelloFrame } from './daemon-client-frame-guards'
import { canReleaseHostProcessKillOnCloseJob } from '../../windows/windows-pty-job'
import type { DaemonFileLog } from '../observability/daemon-file-log'
import type { DaemonStreamDataBatcher } from '../transport/stream/daemon-stream-data-batcher'
import { createNdjsonParser, encodeNdjson } from '#shared/json-stream/main-process-ndjson-framer'
import {
  BINARY_STREAM_FRAMING,
  type DaemonStreamFraming
} from '../transport/framing/daemon-stream-binary-framing'
import type { DaemonRequest } from '../protocol/daemon-rpc-contract'
import type { DaemonToolRelayFront } from '../tool-relay-front/daemon-tool-relay-front'
import { CONTROL_HELLO_CAPABILITIES, type HelloMessage } from '../protocol/daemon-hello-protocol'
import type { ProviderRelayCapability } from '../protocol/daemon-provider-relay-protocol'
import { answerAfterFence, retryableHelloRefusal } from './daemon-hello-fence'

// Kernel probe timing can exceed this idle delay; producer-stall recovery has its own bound.
const STREAM_SOCKET_KEEPALIVE_DELAY_MS = 30_000

export type ConnectedDaemonClient = {
  clientId: string
  controlSocket: Socket
  streamSocket: Socket | null
  /** Set per stream socket by its hello; absent means NDJSON. */
  streamFraming?: DaemonStreamFraming
  authenticatedPairEstablished: boolean
}

type DaemonClientConnectionOptions = {
  token: string
  protocolVersion: number
  identity: Partial<Record<Exclude<ProviderRelayCapability, 'toolRelayFront'>, true>> & {
    launchNonce: string | null
    startedAtMs: number | null
    entryPath: string | null
    appVersion: string | null
    spawnerExecPath: string | null
    providerSpawn?: true
    /** Advertised as `toolRelayFront`; its `tool-relay` connections are spliced into it. */
    toolRelayFront?: DaemonToolRelayFront
    /** Awaited, when it returns one, before this hello is answered; false turns the client away. */
    beforeHello?: (hello: HelloMessage) => Promise<boolean> | undefined
  }
  log: DaemonFileLog
  streamDataBatcher: DaemonStreamDataBatcher
  isAcceptingWork: () => boolean
  isRetainedForChats?: () => boolean
  onTransportChanged: () => void
  onConnectionAccepted: () => void
  onAuthenticatedPair: () => void
  onLastAuthenticatedClientDisconnected: () => void
  onControlRequest: (socket: Socket, clientId: string, request: DaemonRequest) => void
  onControlReplaced: (clientId: string) => void
  onClientDisconnected: (clientId: string) => void
  onStreamDisconnected: (clientId: string) => void
}

export class DaemonClientConnections {
  private readonly clients = new Map<string, ConnectedDaemonClient>()
  private readonly transportSockets = new Set<Socket>()
  private launchPaths: { launchSocketPath: string; launchTokenPath: string } | null = null

  setLaunchEndpointPaths(launchSocketPath: string, launchTokenPath: string): void {
    this.launchPaths ??= { launchSocketPath, launchTokenPath }
  }

  /** Changes when the daemon moves aside for its successor, or back. */
  protocolVersion: number

  constructor(private readonly options: DaemonClientConnectionOptions) {
    this.protocolVersion = options.protocolVersion
  }

  accept(socket: Socket): void {
    this.options.onConnectionAccepted()
    this.transportSockets.add(socket)
    socket.once('close', () => {
      if (this.transportSockets.delete(socket)) {
        this.options.onTransportChanged()
      }
    })
    socket.on('error', () => socket.destroy())

    if (!this.options.isAcceptingWork()) {
      socket.end(retryableHelloRefusal())
      return
    }
    const decoder = new StringDecoder('utf8')
    const parser = createNdjsonParser(
      (message) => this.handleFirstMessage(socket, message),
      () => socket.destroy()
    )
    socket.on('data', (chunk) => parser.feed(decoder.write(chunk)))
  }

  get(clientId: string): ConnectedDaemonClient | undefined {
    return this.clients.get(clientId)
  }

  values(): IterableIterator<ConnectedDaemonClient> {
    return this.clients.values()
  }

  get size(): number {
    return this.clients.size
  }

  get transportCount(): number {
    return this.transportSockets.size
  }

  hasOnlyTransportsFor(client: ConnectedDaemonClient): boolean {
    return [...this.transportSockets].every(
      (transport) => transport === client.controlSocket || transport === client.streamSocket
    )
  }

  dispose(): void {
    for (const client of this.clients.values()) {
      client.controlSocket.destroy()
      client.streamSocket?.destroy()
    }
    this.clients.clear()
    for (const socket of this.transportSockets) {
      socket.destroy()
    }
    this.transportSockets.clear()
  }

  private handleFirstMessage(socket: Socket, message: unknown): void {
    if (!isHelloFrame(message)) {
      this.options.log.log('client-hello-rejected', { reason: 'expected-hello' })
      socket.write(encodeNdjson({ type: 'hello', ok: false, error: 'Expected hello' }))
      socket.destroy()
      return
    }
    const hello = message
    if (hello.version !== this.protocolVersion) {
      this.options.log.log('client-hello-rejected', {
        reason: 'protocol-mismatch',
        clientVersion: hello.version
      })
      socket.write(encodeNdjson({ type: 'hello', ok: false, error: 'Protocol version mismatch' }))
      socket.destroy()
      return
    }
    if (hello.token !== this.options.token) {
      this.options.log.log('client-hello-rejected', { reason: 'invalid-token', role: hello.role })
      socket.write(encodeNdjson({ type: 'hello', ok: false, error: 'Invalid token' }))
      socket.destroy()
      return
    }
    const front = this.options.identity.toolRelayFront
    const toolRelay = hello.role === 'tool-relay' && front !== undefined
    if (hello.role !== 'control' && hello.role !== 'stream' && !toolRelay) {
      this.options.log.log('client-hello-rejected', { reason: 'invalid-role', role: hello.role })
      socket.end(encodeNdjson({ type: 'hello', ok: false, error: 'Invalid role' }))
      return
    }
    const fence = this.options.identity.beforeHello?.(hello)
    if (fence) {
      answerAfterFence(socket, fence, () => this.acceptHello(socket, hello, toolRelay))
      return
    }
    this.acceptHello(socket, hello, toolRelay)
  }

  private acceptHello(socket: Socket, hello: HelloMessage, toolRelay: boolean): void {
    const front = this.options.identity.toolRelayFront
    const streamFraming: DaemonStreamFraming =
      hello.role === 'stream' && hello.streamFraming === BINARY_STREAM_FRAMING
        ? BINARY_STREAM_FRAMING
        : 'ndjson'
    this.options.log.log('client-hello-accepted', {
      role: hello.role,
      clientId: hello.clientId,
      ...(hello.role === 'stream' ? { streamFraming } : {})
    })
    const identity = this.options.identity
    const windowsReleasableHostJob = canReleaseHostProcessKillOnCloseJob()
    socket.write(
      encodeNdjson({
        type: 'hello',
        ok: true,
        // Negotiate on the last NDJSON line before the client switches to binary frames.
        ...(streamFraming === BINARY_STREAM_FRAMING ? { streamFraming } : {}),
        ...daemonHelloResizeModel(),
        ...(hello.role === 'control' ? CONTROL_HELLO_CAPABILITIES : {}),
        ...(identity.launchNonce && identity.startedAtMs
          ? {
              daemonIdentity: {
                ...(identity.providerSpawn ? { providerSpawn: true } : {}),
                ...(identity.providerRelay ? { providerRelay: true } : {}),
                ...(identity.providerRelayKeep ? { providerRelayKeep: true } : {}),
                ...(identity.providerRelayAcks ? { providerRelayAcks: true } : {}),
                ...(identity.providerRelayTypedDialogs ? { providerRelayTypedDialogs: true } : {}),
                ...(identity.providerRelayUnendableCap ? { providerRelayUnendableCap: true } : {}),
                ...(identity.toolRelayFront ? { toolRelayFront: true } : {}),
                ...(windowsReleasableHostJob ? { windowsReleasableHostJob: true } : {}),
                ...(this.options.isRetainedForChats?.() ? { retainedForChats: true } : {}),
                runtime: 'bun' in process.versions ? 'bun' : 'node',
                pid: process.pid,
                startedAtMs: identity.startedAtMs,
                launchNonce: identity.launchNonce,
                ...(identity.entryPath ? { entryPath: identity.entryPath } : {}),
                ...(identity.appVersion ? { appVersion: identity.appVersion } : {}),
                ...(identity.spawnerExecPath ? { spawnerExecPath: identity.spawnerExecPath } : {}),
                ...this.launchPaths
              }
            }
          : {})
      })
    )

    if (hello.role === 'control') {
      this.installControlSocket(socket, hello.clientId)
      return
    }
    if (toolRelay && front && hello.frontConnectionId !== undefined) {
      // Its own connection, not a client's; nothing past its hello is read before the splice.
      // The front owns it from here, so its close (one per tool call) re-runs no idle check.
      this.transportSockets.delete(socket)
      socket.removeAllListeners('data')
      socket.pause()
      front.splice(hello.frontConnectionId, socket, hello.clientId)
      return
    }
    if (hello.role === 'stream') {
      const client = this.clients.get(hello.clientId)
      if (!client) {
        socket.destroy()
        return
      }
      this.installStreamSocket(socket, client, streamFraming)
      client.authenticatedPairEstablished = true
      this.options.onAuthenticatedPair()
      return
    }
    socket.destroy()
  }

  private installControlSocket(socket: Socket, clientId: string): void {
    const previous = this.clients.get(clientId)
    const client: ConnectedDaemonClient = {
      clientId,
      controlSocket: socket,
      streamSocket: null,
      authenticatedPairEstablished: false
    }
    this.clients.set(clientId, client)
    this.setupControlParser(socket, clientId)
    if (!previous) {
      return
    }
    this.options.onControlReplaced(clientId)
    this.recordFullyAuthenticatedDisconnect(previous.authenticatedPairEstablished)
    previous.streamSocket?.destroy()
    previous.controlSocket.destroy()
  }

  private setupControlParser(socket: Socket, clientId: string): void {
    const decoder = new StringDecoder('utf8')
    const parser = createNdjsonParser(
      (message) => {
        if (isDaemonRequestFrame(message)) {
          this.options.onControlRequest(socket, clientId, message)
          return
        }
        this.options.log.log('client-frame-rejected', { clientId })
        socket.destroy()
      },
      () => {}
    )
    socket.removeAllListeners('data')
    socket.on('data', (chunk) => parser.feed(decoder.write(chunk)))
    socket.on('close', () => {
      const client = this.clients.get(clientId)
      if (client?.controlSocket !== socket) {
        return
      }
      this.options.onClientDisconnected(clientId)
      const wasFullyAuthenticated = client.authenticatedPairEstablished
      client.streamSocket?.destroy()
      this.clients.delete(clientId)
      this.recordFullyAuthenticatedDisconnect(wasFullyAuthenticated)
      this.options.onTransportChanged()
    })
  }

  private recordFullyAuthenticatedDisconnect(wasFullyAuthenticated: boolean): void {
    if (
      wasFullyAuthenticated &&
      ![...this.clients.values()].some((client) => client.authenticatedPairEstablished) &&
      this.options.isAcceptingWork()
    ) {
      this.options.onLastAuthenticatedClientDisconnected()
    }
  }

  private installStreamSocket(
    socket: Socket,
    client: ConnectedDaemonClient,
    streamFraming: DaemonStreamFraming
  ): void {
    const previous = client.streamSocket
    socket.removeAllListeners('data')
    // Probe half-open TCP peers; local pipes and SSH relay stalls still need the producer watchdog.
    socket.setKeepAlive(true, STREAM_SOCKET_KEEPALIVE_DELAY_MS)
    client.streamSocket = socket
    client.streamFraming = streamFraming
    socket.on('drain', () => this.options.streamDataBatcher.flush(client.clientId))
    const cleanup = (): void => {
      socket.removeListener('close', cleanup)
      socket.removeListener('error', cleanup)
      if (this.clients.get(client.clientId) !== client || client.streamSocket !== socket) {
        return
      }
      this.options.onStreamDisconnected(client.clientId)
      client.streamSocket = null
    }
    socket.on('close', cleanup)
    socket.on('error', cleanup)
    if (previous && previous !== socket) {
      previous.destroy()
      this.options.streamDataBatcher.replaceStream(client.clientId)
      this.options.streamDataBatcher.flush(client.clientId)
    }
  }
}
