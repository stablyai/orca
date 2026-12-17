import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { placeUnshownLiveTerminalsBestEffort } from '../../terminal/adoption/unshown-live-terminal-placement'
import {
  PinnedPortUnavailableError,
  WebSocketTransport
} from '../transports/websocket/ws-transport'
import { wsFallbackPortLadder } from '../transports/websocket/ws-fallback-port-store'
import type { DeviceRegistry } from './pairing/device-registry'
import type { E2EEKeypair } from './pairing/e2ee-keypair'
import { UnpairedDeviceAuthThrottle } from '../mobile/unpaired-device-auth-throttle'
import { MobileSocketWiring } from '../mobile/mobile-socket-wiring'
import { RuntimeRpcWebSocketDispatch } from './runtime-rpc-websocket-dispatch'
import {
  formatWsEndpoint,
  WS_BIND_HOST_ALL_INTERFACES,
  WS_BIND_HOST_LOOPBACK
} from './runtime-rpc-pairing-types'
import { forgetPeerViewPicks } from '../../../bots/team-share/teammate-peer-view-request'
import { publishServerIdentity, prepareWebSocketBinding } from './runtime-rpc-lifecycle'

export class RuntimeRpcWebSocketLifecycle extends RuntimeRpcWebSocketDispatch {
  start(): Promise<void> {
    return this.local.start(() => this.startWebSocket())
  }

  async startWebSocket(): Promise<void> {
    // Per-device tokens/E2EE avoid React Native's inability to pin self-signed TLS certificates.
    if (this.enableWebSocket) {
      // Flush deferred lastSeen before replacement registry reads disk.
      this.deviceRegistry?.flushPendingLastSeen()
      const pairingIdentity = this.loadPairingIdentity()
      if (pairingIdentity.ok) {
        // Servers that came into contact before the phone list was readable are checked now.
        this.queueRelayPhonesChanged()
        // A connector that said hello before this (orca serve) says it again, now with hostKey.
        this.runtime.notifyBotShareHostKeyReady()
        // Phone credential removals a quit left queued go to Orca Cloud again.
        void this.phoneCredentialOutbox.drain()
        this.hostDescriptor = await publishServerIdentity(this.runtime, this.userDataPath)
        try {
          const host = this.resolveInitialWebSocketBindHost()
          const binding = await prepareWebSocketBinding(this.wsPort, {
            options: this.serveNetworkSources,
            bindHost: host,
            userDataPath: this.userDataPath,
            devices: pairingIdentity.deviceRegistry.listDevices()
          })
          this.webSocketSourceGuard = binding.sourceGuard
          const { transport, endpoint } = await this.startWebSocketTransport({
            host,
            port: this.wsPort,
            preferPinnedPort: this.preferPinnedWsPort,
            requirePinnedPort: this.requirePinnedWsPort,
            fallbackPort: binding.fallbackPort
          })
          binding.record(transport)
          this.local.activeTransports.push(transport)
          this.local.transports.push({ kind: 'websocket', endpoint })
        } catch (error) {
          // WS is supplementary; keep Unix transport serving if it fails.
          console.error('[runtime] Failed to start WebSocket transport:', error)
          this.mobileSocketWiring?.dispose()
          this.mobileSocketWiring = null
          if (error instanceof PinnedPortUnavailableError) {
            throw error
          }
        }
      }
    }
  }

  // Default to loopback until explicit network pairing or a connected network-reach grant; local-only browser grants (STA-2370) and Relay-only phones (#36632) must never trigger reconnect exposure.
  protected resolveInitialWebSocketBindHost(): string {
    if (this.pinnedBindHost) {
      return this.pinnedBindHost
    }
    if (this.exposeNetworkByDefault) {
      return WS_BIND_HOST_ALL_INTERFACES
    }
    const hasConnectedNetworkDevice =
      this.deviceRegistry
        ?.listDevices()
        .some((device) => device.lastSeenAt > 0 && device.pairingReach === 'network') ?? false
    return hasConnectedNetworkDevice ? WS_BIND_HOST_ALL_INTERFACES : WS_BIND_HOST_LOOPBACK
  }

  // Share WS construction/wiring between startup and pairing-time rebind.
  protected async startWebSocketTransport(options: {
    host: string
    port: number
    preferPinnedPort: boolean
    requirePinnedPort?: boolean
    fallbackPort?: number
  }): Promise<{ transport: WebSocketTransport; endpoint: string }> {
    const deviceRegistry = this.deviceRegistry
    const e2eeKeypair = this.e2eeKeypair
    if (!deviceRegistry || !e2eeKeypair) {
      throw new Error('WebSocket transport requires an initialized pairing identity')
    }
    const wsTransport = new WebSocketTransport({
      host: options.host,
      port: options.port,
      staticRoot: this.webClientRoot,
      ...this.webSocketSourceGuardOption(),
      ...(options.fallbackPort !== undefined ? { fallbackPort: options.fallbackPort } : {}),
      ...(options.preferPinnedPort ? { preferPinnedPort: true } : {}),
      ...(options.requirePinnedPort ? { requirePinnedPort: true } : {}),
      fallbackLadder: wsFallbackPortLadder(this.wsPort)
    })
    const mobileSocketWiring = this.ensureMobileSocketWiring(deviceRegistry, e2eeKeypair)
    this.detachWebSocketWiring = mobileSocketWiring.attachTransport(wsTransport, (ws) =>
      wsTransport.peerSourceOf(ws)
    )

    try {
      await wsTransport.start()
    } catch (error) {
      // Detach listeners that failed to bind so session wiring never retains dead revocation targets.
      this.detachWebSocketWiring?.()
      this.detachWebSocketWiring = null
      throw error
    }
    this.wsBoundHost = options.host
    return {
      transport: wsTransport,
      endpoint: formatWsEndpoint(options.host, wsTransport.resolvedPort)
    }
  }

  // Direct/relay sockets share session wiring captured by brokers; swap transports within it during rebind or relay identity/binary/revocation state is lost.
  protected ensureMobileSocketWiring(
    deviceRegistry: DeviceRegistry,
    e2eeKeypair: E2EEKeypair
  ): MobileSocketWiring {
    if (this.mobileSocketWiring) {
      return this.mobileSocketWiring
    }
    // Allow one re-pair notification per session, including across rebinds.
    this.unpairedDeviceAuthThrottle = new UnpairedDeviceAuthThrottle({
      onTrigger: () => this.onUnpairedDeviceAuthFailure?.()
    })
    const connectionLog = this.startClientConnectionLog()
    const mobileSocketWiring = new MobileSocketWiring({
      deviceRegistry,
      ...(this.botShareDevices ? { botShareDevices: this.botShareDevices } : {}),
      e2eeKeypair,
      onText: (socket, plaintext, reply, sendBinary) => {
        void this.trackSocketRequest(socket, plaintext, reply, () =>
          this.handleWebSocketMessage(
            plaintext,
            reply,
            sendBinary,
            undefined,
            socket.ws,
            socket.device.deviceToken ?? null,
            socket
          )
        )
      },
      onBinary: (socket, bytes) => {
        this.handleWebSocketBinaryMessage(bytes, socket.ws, socket)
      },
      onReady: (socket, firstPairedDevice) => {
        connectionLog.record('connected', socket)
        if (socket.transport.transport === 'direct') {
          this.authenticatedSourceRecorder.note(socket.transport.sourceClass)
        }
        if (firstPairedDevice) {
          this.emitDesktopPairingNotification({
            kind: 'device-paired',
            deviceId: firstPairedDevice.deviceId,
            deviceName: firstPairedDevice.name,
            scope: firstPairedDevice.scope,
            source:
              socket.transport.transport === 'relay'
                ? 'relay'
                : (socket.transport.sourceClass ?? 'private'),
            pairedAt: Date.now()
          })
        }
        this.mobileRelayPairingProvider?.onDemandStateChanged?.()
        if (socket.clientCapabilities.includes(AGENT_LAUNCH_RUNTIME_CAPABILITY)) {
          this.runtime.noteAgentLaunchClientReady?.()
        }
        // Publish every live host terminal as a tab on attach.

        void placeUnshownLiveTerminalsBestEffort(this.runtime)

        // Update capabilities once per socket; only phones send their own later update. A
        // teammate's window never changes how this host raises its own unread flags.
        if (socket.device.scope === 'runtime' && !socket.device.botShare) {
          this.noteRemoteRuntimeClientReady(socket)
          this.runtime.sidebarFacts?.noteRuntimeClient(
            socket.connectionId,
            socket.clientCapabilities
          )
        }
      },
      onClose: (socket, hasOtherConnections) => {
        if (!socket) {
          return
        }
        this.abortWebSocketDispatches(socket.ws)
        this.stagedReplies.dropSocket(socket.ws)
        this.mobileDesktopRelay?.closePhoneConnection(socket.connectionId)
        this.binaryChannels.closeSocket(socket.connectionId)
        // Stream cleanup is socket-scoped; disconnect state spans all transports for that device.
        this.runtime.cleanupSubscriptionsForConnection(socket.connectionId)
        // Optional: runtime stand-ins without staged saves must still close cleanly.
        void this.runtime.stagedFileSaves?.abortConnection(socket.connectionId)
        this.binaryMessageRouter.deleteConnection(socket.connectionId)
        this.declaredDesktopClients.forget(socket.connectionId)
        forgetPeerViewPicks(this.runtime, socket.device)
        connectionLog.record('disconnected', socket)
        if (!hasOtherConnections) {
          this.runtime.onClientDisconnected(socket.device.deviceId)
          if (socket.device.clientId !== socket.device.deviceId) {
            this.runtime.onClientDisconnected(socket.device.clientId)
          }
        }
      },
      // Relay handles authorization upstream; only direct failures prompt local re-pairing.
      onUnpairedDeviceAuthFailure: (metadata) => {
        if (metadata.transport === 'direct') {
          this.unpairedDeviceAuthThrottle?.recordFailure()
        }
      }
    })
    this.mobileSocketWiring = mobileSocketWiring
    return mobileSocketWiring
  }
}
