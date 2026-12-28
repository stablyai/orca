import type { ListenPortStatus } from '../../../../shared/remote-runtime/pairing/listen-port'
import {
  createServeNetworkSourceGuard,
  type ServeNetworkSourceOptions
} from './serve-network-source-policy'
import type { WebSocketSourceGuard } from '../transports/websocket/source-admission/ws-network-source-guard'
import {
  clearWsFallbackPort,
  readWsFallbackPort,
  writeWsFallbackPort,
  wsFallbackPortLadder
} from '../transports/websocket/ws-fallback-port-store'
import {
  PinnedPortUnavailableError,
  WebSocketTransport
} from '../transports/websocket/ws-transport'
import type { ClientAdmission } from './client-admission'
import type { ClientSockets } from './client-sockets'
import type { LiveTransports } from './live-transports'
import type { DeviceRegistry } from './pairing/device-registry'
import type { HostPairingIdentity } from './pairing/host-pairing-identity'
import type { PairingNotices } from './pairing/pairing-notices'
import type { RuntimeMetadataPublication } from './runtime-metadata-publication'
import {
  formatWsEndpoint,
  WS_BIND_HOST_ALL_INTERFACES,
  WS_BIND_HOST_LOOPBACK
} from './runtime-rpc-pairing-types'

type ServingWebSocket = { transport: WebSocketTransport; endpoint: string }

type WebSocketListenerOptions = {
  enableWebSocket: boolean
  port: number
  /** Desktop only: the user's Listening port; undefined under `orca serve`. */
  listenPortSetting: number | null | undefined
  preferPinnedPort: boolean
  requirePinnedPort: boolean
  exposeNetworkByDefault: boolean
  pinnedBindHost: string | null
  networkSources: ServeNetworkSourceOptions | null
  webClientRoot: string | undefined
  userDataPath: string
}

/** The address paired clients dial: loopback until something must be reached from the network. */
export class WebSocketListener {
  private sourceGuard: WebSocketSourceGuard | null = null
  // Track actual WS bind host for pairing exposure transitions (STA-2370).
  private boundHost: string | null = null
  // Share one pending rebind across concurrent pairing offers (STA-2370).
  private exposure: Promise<void> | null = null
  // Stop fences new exposure and waits pending rebind before taking transport snapshots (STA-2370).
  private stopping = false
  // Rebind swaps transports inside session wiring so captured relay sockets remain attached.
  private detachFromSockets: (() => void) | null = null
  private pinnedPortFailure: PinnedPortUnavailableError | null = null
  private readonly port: number
  private readonly requirePinnedPort: boolean

  constructor(
    private readonly options: WebSocketListenerOptions,
    private readonly host: {
      identity: Pick<HostPairingIdentity, 'deviceRegistry' | 'e2eeKeypair' | 'botShareDevices'>
      admission: Pick<ClientAdmission, 'guardSources'>
      sockets: Pick<ClientSockets, 'ensureWiring'>
      transports: Pick<LiveTransports, 'findWebSocket' | 'replaceWebSocket' | 'dropWebSocket'>
      metadata: Pick<RuntimeMetadataPublication, 'write'>
      notices: Pick<PairingNotices, 'pairedDevicesChanged'>
    }
  ) {
    const { listenPortSetting } = options
    this.port = listenPortSetting ?? options.port
    this.requirePinnedPort = options.requirePinnedPort || typeof listenPortSetting === 'number'
  }

  start(deviceRegistry: DeviceRegistry): Promise<ServingWebSocket> {
    const host = this.initialBindHost()
    const { port, requirePinnedPort } = this
    const { userDataPath, preferPinnedPort } = this.options
    this.sourceGuard = createServeNetworkSourceGuard({
      options: this.options.networkSources,
      bindHost: host,
      userDataPath,
      devices: deviceRegistry.listDevices()
    })
    return this.listen({
      host,
      port,
      preferPinnedPort,
      requirePinnedPort,
      // Persist fallback ports for paired endpoints (STA-1511); explicit zero remains random for E2E.
      ...(port !== 0 ? { fallbackPort: readWsFallbackPort(userDataPath) } : {})
    })
  }

  /** Keeps the port the first listener got, so paired clients find it there after a restart. */
  rememberStartedPort(transport: WebSocketTransport): void {
    const { port } = this
    const { userDataPath } = this.options
    if (port !== 0 && transport.resolvedPort !== port) {
      writeWsFallbackPort(userDataPath, transport.resolvedPort)
    } else if (transport.persistedFallbackFailed) {
      clearWsFallbackPort(userDataPath)
    }
  }

  /** Refuses new exposure; the pending one, if any, still has to settle. */
  fenceExposure(): Promise<void> | null {
    this.stopping = true
    return this.exposure
  }

  forgetSocketAttachment(): void {
    this.detachFromSockets = null
  }

  // Advertise addresses the widened listener will answer, not its current loopback bind.
  get exposureBindHost(): string {
    return this.options.pinnedBindHost ?? WS_BIND_HOST_ALL_INTERFACES
  }

  // The host the listener answers on right now, before any widening; null until it starts.
  get bound(): string | null {
    return this.boundHost
  }

  get usesDesktopSetting(): boolean {
    return this.options.listenPortSetting !== undefined
  }

  get pinnedPortError(): PinnedPortUnavailableError | null {
    return this.pinnedPortFailure
  }

  /** Null for `orca serve`, whose port comes from its flags. */
  portStatus(): ListenPortStatus | null {
    const { listenPortSetting, port } = this.options
    if (listenPortSetting === undefined) {
      return null
    }
    return {
      pinnedPort: listenPortSetting,
      defaultPort: port,
      boundPort: this.host.transports.findWebSocket()?.transport.resolvedPort ?? null,
      pinnedPortUnavailable: this.pinnedPortFailure !== null
    }
  }

  // LAN opt-in rebinds loopback and disconnects local clients; reuse their already-issued port so all endpoints can reconnect (STA-2370).
  async ensureNetworkExposure(): Promise<void> {
    // A pinned bind is the operator's exposure choice: never widen it; offers advertise only what it answers.
    if (this.options.pinnedBindHost) {
      return
    }
    if (
      !this.options.enableWebSocket ||
      this.stopping ||
      this.boundHost === WS_BIND_HOST_ALL_INTERFACES
    ) {
      return
    }
    // Coalesce pairing rebinds or competing stop/start races can strand the listener on another port.
    if (!this.exposure) {
      this.exposure = this.widen().finally(() => {
        this.exposure = null
        // Settings re-reads the listening port, which a rebind can move even when no device changes.
        this.host.notices.pairedDevicesChanged({ labelOnly: true })
      })
    }
    return this.exposure
  }

  private async widen(): Promise<void> {
    const serving = this.host.transports.findWebSocket()
    if (!serving) {
      return
    }
    const { transport: current, index } = serving
    const previousPort = current.resolvedPort
    let widened: ServingWebSocket
    try {
      // Detach old listener, then reattach new transport to the same wiring so relay state/revocation survive.
      this.detachFromSockets?.()
      await current.stop()
      widened = await this.listen({
        host: WS_BIND_HOST_ALL_INTERFACES,
        port: previousPort,
        preferPinnedPort: true,
        requirePinnedPort: this.requirePinnedPort
      })
    } catch (error) {
      // Failed wide bind must restore loopback on the same port, retain retry state, then propagate failure; never advertise unserved LAN.
      console.error('[runtime] Failed to widen WebSocket transport for pairing:', error)
      await this.restoreLoopback(index, previousPort)
      throw error
    }
    // Track live wide transport before metadata write so persistence failure cannot orphan it outside shutdown.
    this.host.transports.replaceWebSocket(index, widened)
    try {
      // Persist any fallback port so paired endpoints match it on restart (STA-1511).
      if (this.port !== 0 && widened.transport.resolvedPort !== this.port) {
        writeWsFallbackPort(this.options.userDataPath, widened.transport.resolvedPort)
      }
      this.host.metadata.write()
    } catch (persistError) {
      // Persistence failure cannot undo an already-live tracked listener; in-memory endpoint is valid.
      console.error(
        '[runtime] Widened WebSocket listener but failed to persist pairing metadata:',
        persistError
      )
    }
  }

  // Restore a failed widen's loopback listener; retain loopback bound-host state for later exposure retry.
  private async restoreLoopback(index: number, previousPort: number): Promise<void> {
    let restored: ServingWebSocket
    try {
      restored = await this.listen({
        host: WS_BIND_HOST_LOOPBACK,
        port: previousPort,
        preferPinnedPort: true,
        requirePinnedPort: this.requirePinnedPort
      })
    } catch (recoveryError) {
      // If loopback recovery also fails, drop dead WS metadata; Unix still serves until restart.
      console.error(
        '[runtime] Failed to restore WebSocket transport after widen failure:',
        recoveryError
      )
      this.host.transports.dropWebSocket(index)
      this.boundHost = null
      try {
        this.host.metadata.write()
      } catch {
        // Metadata already describes the removed listener; no further recovery needed.
      }
      return
    }
    // Track restored loopback before persistence so write failure cannot orphan a live listener.
    this.host.transports.replaceWebSocket(index, restored)
    try {
      this.host.metadata.write()
    } catch (persistError) {
      // Keep serving through persistence failure; loopback is already live and tracked.
      console.error(
        '[runtime] Restored loopback WebSocket listener but failed to persist metadata:',
        persistError
      )
    }
  }

  // Default to loopback until explicit network pairing or a connected network-reach grant; local-only browser grants (STA-2370) and Relay-only phones (#36632) must never trigger reconnect exposure.
  private initialBindHost(): string {
    if (this.options.pinnedBindHost) {
      return this.options.pinnedBindHost
    }
    if (this.options.exposeNetworkByDefault) {
      return WS_BIND_HOST_ALL_INTERFACES
    }
    const hasConnectedNetworkDevice =
      this.host.identity.deviceRegistry
        ?.listDevices()
        .some((device) => device.lastSeenAt > 0 && device.pairingReach === 'network') ?? false
    return hasConnectedNetworkDevice ? WS_BIND_HOST_ALL_INTERFACES : WS_BIND_HOST_LOOPBACK
  }

  // Share WS construction/wiring between startup and pairing-time rebind.
  private async listen(options: {
    host: string
    port: number
    preferPinnedPort: boolean
    requirePinnedPort?: boolean
    fallbackPort?: number
  }): Promise<ServingWebSocket> {
    const { deviceRegistry, e2eeKeypair, botShareDevices } = this.host.identity
    if (!deviceRegistry || !e2eeKeypair) {
      throw new Error('WebSocket transport requires an initialized pairing identity')
    }
    const wsTransport = new WebSocketTransport({
      host: options.host,
      port: options.port,
      staticRoot: this.options.webClientRoot,
      ...this.host.admission.guardSources(this.sourceGuard),
      ...(options.fallbackPort !== undefined ? { fallbackPort: options.fallbackPort } : {}),
      ...(options.preferPinnedPort ? { preferPinnedPort: true } : {}),
      ...(options.requirePinnedPort ? { requirePinnedPort: true } : {}),
      fallbackLadder: wsFallbackPortLadder(this.port)
    })
    const wiring = this.host.sockets.ensureWiring(deviceRegistry, e2eeKeypair, botShareDevices)
    this.detachFromSockets = wiring.attachTransport(wsTransport, (ws) =>
      wsTransport.peerSourceOf(ws)
    )

    try {
      await wsTransport.start()
    } catch (error) {
      // Detach listeners that failed to bind so session wiring never retains dead revocation targets.
      this.detachFromSockets?.()
      this.detachFromSockets = null
      if (error instanceof PinnedPortUnavailableError) {
        this.pinnedPortFailure = error
      }
      throw error
    }
    this.pinnedPortFailure = null
    this.boundHost = options.host
    return {
      transport: wsTransport,
      endpoint: formatWsEndpoint(options.host, wsTransport.resolvedPort)
    }
  }
}
