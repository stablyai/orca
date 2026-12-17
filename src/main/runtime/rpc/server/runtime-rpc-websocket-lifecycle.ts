import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { placeUnshownLiveTerminalsBestEffort } from '../../terminal/adoption/unshown-live-terminal-placement'
import {
  PinnedPortUnavailableError,
  WebSocketTransport
} from '../transports/websocket/ws-transport'
import { wsFallbackPortLadder } from '../transports/websocket/ws-fallback-port-store'
import type { DeviceRegistry } from './pairing/device-registry'
import { matchesStoredE2EEKeypair, type E2EEKeypair } from './pairing/e2ee-keypair'
import { UnpairedDeviceAuthThrottle } from '../mobile/unpaired-device-auth-throttle'
import { MobileSocketWiring } from '../mobile/mobile-socket-wiring'
import { RuntimeRpcWebSocketDispatch } from './runtime-rpc-websocket-dispatch'
import {
  E2EE_KEY_UNAVAILABLE_GUIDANCE,
  pairingUnavailable,
  formatWsEndpoint,
  type PairingOfferUnavailable,
  WS_BIND_HOST_ALL_INTERFACES,
  WS_BIND_HOST_LOOPBACK
} from './runtime-rpc-pairing-types'
import { forgetPeerViewPicks } from '../../../bots/team-share/teammate-peer-view-request'
import { prepareWebSocketBinding } from './runtime-rpc-lifecycle'

export class RuntimeRpcWebSocketLifecycle extends RuntimeRpcWebSocketDispatch {
  async start(): Promise<void> {
    const started = await this.local.start(async () => {
      let failure: PairingOfferUnavailable | undefined
      try {
        failure = await this.startWebSocket()
      } catch (error) {
        if (this.serveNetworkSources || error instanceof PinnedPortUnavailableError) {
          throw error
        }
        console.error('[runtime] Failed to start WebSocket transport:', error)
      }
      if (failure?.reason === 'e2ee_key_unavailable' && this.local.keypair) {
        throw new Error(failure.guidance)
      }
    })
    if (started) {
      this.activateDeviceRegistry()
    }
  }

  async startWebSocket(assertRunning?: () => void): Promise<PairingOfferUnavailable | undefined> {
    if (!this.enableWebSocket) {
      return
    }
    // Flush deferred lastSeen before replacement registry reads disk.
    this.deviceRegistry?.flushPendingLastSeen()
    const keypair = this.local.keypair
    const storedKeyMatches =
      !keypair || (await matchesStoredE2EEKeypair(this.userDataPath, keypair))
    assertRunning?.()
    const identity = this.loadPairingIdentity(storedKeyMatches)
    if (!identity.ok) {
      return identity.failure
    }
    this.hostDescriptor = await this.local.publishIdentity()
    assertRunning?.()
    const host = this.resolveInitialWebSocketBindHost()
    const binding = await prepareWebSocketBinding(this.wsPort, {
      options: this.serveNetworkSources,
      bindHost: host,
      userDataPath: this.userDataPath,
      devices: identity.deviceRegistry.listDevices()
    })
    assertRunning?.()
    this.webSocketSourceGuard = binding.sourceGuard
    try {
      const { transport, endpoint } = await this.startWebSocketTransport({
        host,
        port: this.wsPort,
        preferPinnedPort: this.preferPinnedWsPort,
        requirePinnedPort: this.requirePinnedWsPort,
        fallbackPort: binding.fallbackPort,
        assertRunning
      })
      this.trackWebSocket(transport, endpoint)
      assertRunning?.()
      binding.record(transport)
    } catch (error) {
      this.mobileSocketWiring?.dispose()
      this.mobileSocketWiring = null
      if (error instanceof IdentityChangedError) {
        this.pairingInitializationFailure = pairingUnavailable(
          'e2ee_key_unavailable',
          E2EE_KEY_UNAVAILABLE_GUIDANCE
        )
        return this.pairingInitializationFailure
      }
      throw error
    }
    this.queueRelayPhonesChanged()
    void this.phoneCredentialOutbox.drain()
    return undefined
  }

  protected lastBinding?: { host: string; port: number }

  protected trackWebSocket(transport: WebSocketTransport, endpoint: string): void {
    const { signal } = this.local.listenerShutdown
    const keypair = this.local.keypair
    this.local.activeTransports.push(transport)
    this.transports.push({ kind: 'websocket', endpoint })
    this.pairingInitializationFailure = null
    this.local.revalidateWebSocket = async () => {
      const matches = keypair && (await matchesStoredE2EEKeypair(this.userDataPath, keypair))
      if (signal.aborted || this.stopping || !this.local.activeTransports.includes(transport)) {
        return false
      }
      if (!matches) {
        this.pairingInitializationFailure = pairingUnavailable(
          'e2ee_key_unavailable',
          E2EE_KEY_UNAVAILABLE_GUIDANCE
        )
        this.local.metadataDirty = true
        await this.dropWebSocket(transport)
      }
      return !signal.aborted && this.local.pairingAllowed
    }
  }

  protected async dropWebSocket(transport: WebSocketTransport): Promise<void> {
    this.local.revalidateWebSocket = undefined
    this.detachWebSocketWiring?.()
    this.detachWebSocketWiring = null
    this.wsBoundHost = null
    const index = this.local.activeTransports.indexOf(transport)
    this.transports.splice(index, 1)
    this.local.activeTransports.splice(index, 1)
    await transport.stop()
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
    assertRunning?: () => void
  }): Promise<{ transport: WebSocketTransport; endpoint: string }> {
    const deviceRegistry = this.deviceRegistry
    const e2eeKeypair = this.e2eeKeypair
    if (!deviceRegistry || !e2eeKeypair) {
      throw new Error('WebSocket transport requires an initialized pairing identity')
    }
    let validated = false
    const guard = this.webSocketSourceGuard
    const wsTransport = new WebSocketTransport({
      host: options.host,
      port: options.port,
      staticRoot: this.webClientRoot,
      sourceGuard: {
        admit: (address) => validated && this.registryActive && (guard?.admit(address) ?? true)
      },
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
      const { signal } = this.local.listenerShutdown
      await wsTransport.start(signal, options.assertRunning)
      const keypair = this.local.keypair
      if (!keypair || !(await matchesStoredE2EEKeypair(this.userDataPath, keypair))) {
        throw new IdentityChangedError(E2EE_KEY_UNAVAILABLE_GUIDANCE)
      }
      signal.throwIfAborted()
      options.assertRunning?.()
      validated = true
    } catch (error) {
      // Detach listeners that failed to bind so session wiring never retains dead revocation targets.
      this.detachWebSocketWiring?.()
      this.detachWebSocketWiring = null
      await wsTransport.stop()
      throw error
    }
    this.wsBoundHost = options.host
    this.lastBinding = { host: options.host, port: wsTransport.resolvedPort }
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

class IdentityChangedError extends Error {}
