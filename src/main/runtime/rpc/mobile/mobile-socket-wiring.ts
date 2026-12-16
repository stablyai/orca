import type { RuntimeClientCapabilities } from '../callers/runtime-client-capabilities'
import { randomBytes } from 'node:crypto'
import type { WebSocket } from 'ws'
import type { DeviceEntry } from '../server/pairing/device-entry'
import type { DeviceRegistry } from '../server/pairing/device-registry'
import { EPHEMERAL_DEVICE_SWEEP_INTERVAL_MS } from '../server/pairing/ephemeral-device-rows'
import type { BotShareDeviceStore } from '../server/pairing/bot-share-device-store'
import { socketStillAuthenticated, type SocketDeviceStores } from './mobile-socket-device-key'
import type { E2EEKeypair } from '../server/pairing/e2ee-keypair'
import { E2EEChannel, type E2EEChannelOptions } from './e2ee/e2ee-channel'
import type { DesktopMobileE2EEV2Session } from './e2ee/mobile-e2ee-v2-desktop-session'
import {
  prepareEarlyRelayE2EESession,
  type PreparedEarlyRelayE2EE
} from './mobile-e2ee-early-session'
import { createMobileDeviceAuthResolvers } from './mobile-device-auth-resolvers'
import type { E2EEAuthenticatedDevice } from '../server/mobile-e2ee-authenticated-device'
import { createMobileE2EEOutboundMemoryBudget } from './e2ee/mobile-e2ee-outbound-memory-budget'
import type { RuntimeCapability } from '../../../../shared/remote-runtime/protocol/protocol-version'
import { countIdleBlockingConnections } from './mobile-socket-idle-passive'
import type { RpcBinarySender } from '../transports/rpc-binary-sender'
import type { DirectSocketSource } from '../transports/websocket/ws-transport'

type MobileSocketPayload = string | Uint8Array<ArrayBufferLike>

export type MobileSocketTransportMetadata =
  | DirectSocketSource
  | {
      transport: 'relay'
      relayHostId: string
      relayDeviceId: string
      basisConnId: string
      credentialKind: 'invite' | 'resume'
    }

export type { PreparedEarlyRelayE2EE }

export type MobileSocketTransport = {
  onMessage(
    handler: (data: MobileSocketPayload, reply: (response: string) => void, ws: WebSocket) => void
  ): void
  onConnectionClose(
    handler: (clientId: string | null, ws: WebSocket, hasOtherConnections: boolean) => void
  ): void
  setClientId(ws: WebSocket, clientId: string): void
  terminateClientConnections(clientId: string): number
}

export type AuthenticatedMobileSocket = {
  ws: WebSocket
  connectionId: string
  device: E2EEAuthenticatedDevice
  // Why: a device-key registration proves possession over this exact connection.
  transcriptHashB64: string | null
  clientCapabilities: readonly RuntimeCapability[]
  capabilitySource?: RuntimeClientCapabilities
  transport: MobileSocketTransportMetadata
}

type MobileSocketWiringOptions = {
  mobileAccess?: E2EEChannelOptions['mobileAccess']
  deviceRegistry: DeviceRegistry
  // Teammates' one-bot devices; absent, none sign in.
  botShareDevices?: BotShareDeviceStore
  e2eeKeypair: E2EEKeypair
  onText: (
    socket: AuthenticatedMobileSocket,
    plaintext: string,
    reply: (response: string, method?: string) => void,
    sendBinary: RpcBinarySender
  ) => void
  onBinary: (socket: AuthenticatedMobileSocket, bytes: Uint8Array<ArrayBufferLike>) => void
  onClose: (socket: AuthenticatedMobileSocket | null, hasOtherConnections: boolean) => void
  onReady?: (socket: AuthenticatedMobileSocket, firstPairedDevice?: DeviceEntry) => void
  // Why: stale keys and missing registry entries both fail before RPC can explain the re-pair action.
  onUnpairedDeviceAuthFailure?: (metadata: MobileSocketTransportMetadata) => void
}

export class MobileSocketWiring {
  private closedWith: { code: number; reason: string } | null = null
  private readonly deviceStores: SocketDeviceStores
  private readonly onClose: MobileSocketWiringOptions['onClose']
  private readonly ephemeralSweep: ReturnType<typeof setInterval>
  private readonly channels = new Map<WebSocket, E2EEChannel>()
  private readonly connectionIds = new Map<WebSocket, string>()
  private readonly authenticatedSockets = new Map<WebSocket, AuthenticatedMobileSocket>()
  private readonly transports = new Set<MobileSocketTransport>()
  private readonly outboundMemoryBudget = createMobileE2EEOutboundMemoryBudget()

  constructor(private readonly options: MobileSocketWiringOptions) {
    this.deviceStores = { registry: options.deviceRegistry, shares: options.botShareDevices }
    this.onClose = options.onClose
    this.ephemeralSweep = setInterval(
      () => this.sweepIdleEphemeralDevices(Date.now()),
      EPHEMERAL_DEVICE_SWEEP_INTERVAL_MS
    )
    // Why: bookkeeping must never hold the process open.
    this.ephemeralSweep.unref?.()
  }

  dispose = (): void => clearInterval(this.ephemeralSweep)

  /** Closes each signed-in socket `ended` names, at once, as a revoke closes its device's. */
  closeSockets(ended: (socket: AuthenticatedMobileSocket) => boolean): void {
    for (const socket of Array.from(this.authenticatedSockets.values())) {
      if (ended(socket)) {
        socket.ws.terminate()
      }
    }
  }

  /** Removes idle session-only browser rows and cuts any socket still bound to them. */
  sweepIdleEphemeralDevices(now: number): string[] {
    let removed: string[] = []
    try {
      removed = this.options.deviceRegistry.pruneIdleEphemeralDevices(now, (deviceId) =>
        this.hasAuthenticatedSocket(deviceId)
      )
    } catch (error) {
      console.error('[mobile] Failed to prune idle browser-session devices:', error)
    }
    for (const deviceId of removed) {
      this.terminateDeviceConnections(deviceId)
    }
    return removed
  }

  private hasAuthenticatedSocket(deviceId: string): boolean {
    return Array.from(this.authenticatedSockets.values()).some(
      (socket) => socket.device.deviceId === deviceId
    )
  }

  attachTransport(
    transport: MobileSocketTransport,
    getMetadata: (ws: WebSocket) => MobileSocketTransportMetadata = () => ({ transport: 'direct' })
  ): () => void {
    this.transports.add(transport)
    transport.onMessage((message, _reply, ws) => {
      this.handleRawMessage(transport, ws, message, getMetadata(ws))
    })
    transport.onConnectionClose((_clientId, ws) => this.handleClose(ws))
    let attached = true
    return () => {
      if (!attached) {
        return
      }
      attached = false
      this.transports.delete(transport)
    }
  }

  getConnectionId(ws: WebSocket): string | undefined {
    return this.connectionIds.get(ws)
  }

  get channelCount(): number {
    return this.channels.size
  }

  get connectionCount(): number {
    return this.connectionIds.size
  }

  /** Connections that keep a managed server from idling out; passive watchers don't, but a
   *  socket still in its handshake does, since it can't have declared itself yet. */
  get idleBlockingConnectionCount(): number {
    return countIdleBlockingConnections(this.connectionIds.keys(), (ws) =>
      this.authenticatedSockets.get(ws)
    )
  }

  /** Closes every socket, direct and relayed, with one code, and every later one the same way. */
  closeAllConnections(code: number, reason: string): void {
    this.closedWith = { code, reason }
    for (const ws of Array.from(this.connectionIds.keys())) {
      try {
        ws.close(code, reason)
      } catch {
        // A socket already torn down needs no close frame.
      }
    }
  }

  terminateDeviceConnections(deviceId: string): number {
    let terminated = 0
    for (const transport of this.transports) {
      terminated += transport.terminateClientConnections(deviceId)
    }
    return terminated
  }

  prepareEarlyRelayE2EE(
    transport: MobileSocketTransport,
    metadata: Extract<MobileSocketTransportMetadata, { transport: 'relay' }>,
    e2eeHelloJson: string
  ): PreparedEarlyRelayE2EE | null {
    return prepareEarlyRelayE2EESession({
      e2eeHelloJson,
      serverSecretKey: this.options.e2eeKeypair.secretKey,
      relayHostId: metadata.relayHostId,
      getClosedWith: () => this.closedWith,
      hasChannel: (ws) => this.channels.has(ws),
      attachSession: (ws, session) => this.createChannel(transport, ws, metadata, session)
    })
  }

  private createChannel(
    transport: MobileSocketTransport,
    ws: WebSocket,
    metadata: MobileSocketTransportMetadata,
    initialV2Session?: DesktopMobileE2EEV2Session
  ): E2EEChannel {
    const connectionId = randomBytes(8).toString('hex')
    this.connectionIds.set(ws, connectionId)
    const channel = new E2EEChannel(ws, {
      serverSecretKey: this.options.e2eeKeypair.secretKey,
      transportContext:
        metadata.transport === 'relay'
          ? { transport: 'relay', relayHostId: metadata.relayHostId }
          : { transport: 'direct' },
      requireV2: metadata.transport === 'relay',
      outboundMemoryBudget: this.outboundMemoryBudget,
      initialV2Session,
      mobileAccess: this.options.mobileAccess,
      stillAuthenticated: (device) => socketStillAuthenticated(this.deviceStores, device),
      ...createMobileDeviceAuthResolvers(this.deviceStores, metadata),
      onReady: (readyChannel, device) => {
        const socket = {
          ws,
          connectionId,
          device,
          transcriptHashB64: readyChannel.transcriptHashB64,
          // Read/write capabilities through the connection-owned channel; getter-only updates throw and strand capable phones.
          capabilitySource: readyChannel.capabilitySource,
          get clientCapabilities() {
            return readyChannel.capabilitySource.current
          },
          set clientCapabilities(next: readonly RuntimeCapability[]) {
            readyChannel.capabilitySource.replace(next)
          },
          transport: metadata
        }
        this.authenticatedSockets.set(ws, socket)
        transport.setClientId(ws, device.deviceId)
        // Share devices keep no registry row to update.
        let firstPairedDevice: ReturnType<DeviceRegistry['updateLastSeenDeferred']> = null
        if (!device.botShare) {
          // Do not delay e2ee_authenticated for the secure-file rewrite.
          firstPairedDevice = this.options.deviceRegistry.updateLastSeenDeferred(
            device.deviceId,
            metadata.transport === 'direct' ? metadata.sourceClass : undefined,
            readyChannel.transcriptHashB64 ? 'v2' : 'legacy'
          )
          if (device.deviceToken === undefined) {
            this.options.deviceRegistry.retireForkedTicket(device.deviceId)
          }
        }
        this.options.onReady?.(socket, firstPairedDevice ?? undefined)
      },
      onError: (code, reason) => {
        const reportUnpairedDevice = code === 4001 && reason === 'Unauthorized'
        this.channels.get(ws)?.destroy()
        this.channels.delete(ws)
        ws.close(code, reason)
        if (reportUnpairedDevice) {
          try {
            this.options.onUnpairedDeviceAuthFailure?.(metadata)
          } catch (error) {
            // Renderer delivery can throw during teardown; auth cleanup must still win.
            console.error('[mobile] Failed to report unpaired-device auth failure:', error)
          }
        }
      }
    })
    channel.onMessage((plaintext, reply, sendBinary) => {
      const socket = this.authenticatedSockets.get(ws)
      if (socket) {
        this.options.onText(socket, plaintext, reply, sendBinary)
      }
    })
    channel.onBinaryMessage((bytes) => {
      const socket = this.authenticatedSockets.get(ws)
      if (socket) {
        this.options.onBinary(socket, bytes)
      }
    })
    this.channels.set(ws, channel)
    return channel
  }

  private handleRawMessage(
    transport: MobileSocketTransport,
    ws: WebSocket,
    message: MobileSocketPayload,
    metadata: MobileSocketTransportMetadata
  ): void {
    if (this.closedWith) {
      ws.close(this.closedWith.code, this.closedWith.reason)
      return
    }
    const socket = this.authenticatedSockets.get(ws)
    if (socket && !socketStillAuthenticated(this.deviceStores, socket.device)) {
      ws.close(4001, 'Unauthorized')
      this.handleClose(ws)
      return
    }
    const channel = this.channels.get(ws) ?? this.createChannel(transport, ws, metadata)
    channel.handleRawMessage(message)
  }

  private handleClose(ws: WebSocket): void {
    const socket = this.authenticatedSockets.get(ws) ?? null
    this.authenticatedSockets.delete(ws)
    this.channels.get(ws)?.destroy()
    this.channels.delete(ws)
    this.connectionIds.delete(ws)
    const hasOtherConnections =
      socket !== null &&
      Array.from(this.authenticatedSockets.values()).some(
        (candidate) => candidate.device.deviceId === socket.device.deviceId
      )
    // Session-only idle time starts at disconnect, not connection.
    if (
      socket &&
      !hasOtherConnections &&
      socket.device.deviceToken === undefined &&
      !socket.device.botShare
    ) {
      this.options.deviceRegistry.updateLastSeenDeferred(socket.device.deviceId)
    }
    this.onClose(socket, hasOtherConnections)
  }
}
