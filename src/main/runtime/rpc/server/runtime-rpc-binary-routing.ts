import { teamSharingOn } from '../../../bots/team-share/team-sharing-switch'
import type { WebSocket } from 'ws'
import type { TerminalStreamFrame } from '../../../../shared/terminal/stream/terminal-stream-protocol'
import { DeviceRegistry } from './pairing/device-registry'
import type { PairedDevicesChange } from './pairing/device-registry-store'
import { BotShareDeviceStore } from './pairing/bot-share-device-store'
import { botSharedWithAccount } from '../../../bots/team-share/bot-share-access'
import { loadOrCreateE2EEKeypair } from './pairing/e2ee-keypair'
import { ensureServerIdentity } from './runtime-rpc-lifecycle'
import { RuntimeRpcState } from './runtime-rpc-state'
import { isIdleExemptBinaryFrame } from '../mobile/mobile-socket-idle-passive'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import { RuntimeBinaryChannels } from './runtime-binary-channels'
import {
  DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE,
  E2EE_KEY_UNAVAILABLE_GUIDANCE,
  pairingUnavailable,
  type PairingIdentityInitialization
} from './runtime-rpc-pairing-types'

export class RuntimeRpcBinaryRouting extends RuntimeRpcState {
  /** A channel closes like its stream's own socket would: its stream cleanups, then its handlers. */
  protected readonly binaryChannels = new RuntimeBinaryChannels((connectionId) => {
    this.runtime.cleanupSubscriptionsForConnection(connectionId)
    this.binaryMessageRouter.deleteConnection(connectionId)
  })

  protected registerBinaryStreamHandler(
    connectionId: string | undefined,
    streamId: number,
    handler: (frame: TerminalStreamFrame) => void
  ): () => void {
    return this.binaryMessageRouter.registerTerminalStream(connectionId, streamId, handler)
  }

  protected registerBinaryMessageHandler(
    connectionId: string | undefined,
    handler: (bytes: Uint8Array<ArrayBufferLike>) => void
  ): () => void {
    return this.binaryMessageRouter.registerRawMessage(connectionId, handler)
  }

  /** Binary frames are client data (terminal input, uploads), so they are use on every socket;
   *  a passive socket's channel Close ends a stream and is not. */
  protected handleWebSocketBinaryMessage(
    bytes: Uint8Array<ArrayBufferLike>,
    ws: WebSocket,
    socket?: Pick<AuthenticatedMobileSocket, 'clientCapabilities'>
  ): void {
    if (this.local.idleStopFenced || this.local.candidateFenced) {
      return
    }
    if (!isIdleExemptBinaryFrame(socket, bytes)) {
      this.local.lastClientRequestAt = Date.now()
    }
    const connectionId = this.mobileSocketWiring?.getConnectionId(ws)
    // A paired client's relayed channel goes to its own host link, never to a stream here.
    if (connectionId && this.mobileDesktopRelay?.binaryLanes.route(connectionId, bytes)) {
      return
    }
    const routed =
      connectionId !== undefined &&
      this.binaryChannels.route(connectionId, bytes, (channelConnectionId, payload) =>
        this.binaryMessageRouter.dispatch(channelConnectionId, payload)
      )
    if (!routed) {
      this.binaryMessageRouter.dispatch(connectionId, bytes)
    }
  }

  protected registerWebSocketDispatchAbort(ws: WebSocket): {
    signal: AbortSignal
    dispose: () => void
  } {
    const abortController = new AbortController()
    if (ws.readyState !== ws.OPEN) {
      abortController.abort()
      return { signal: abortController.signal, dispose: () => {} }
    }

    let state = this.wsDispatchAbortStates.get(ws)
    if (!state) {
      state = {
        controllers: new Set(),
        abortOnClose: () => this.abortWebSocketDispatches(ws)
      }
      this.wsDispatchAbortStates.set(ws, state)
      // Why: many streaming RPCs share one WebSocket; one socket-level abort fan-out avoids MaxListenersExceededWarning.
      ws.on('close', state.abortOnClose)
      ws.on('error', state.abortOnClose)
    }
    state.controllers.add(abortController)

    return {
      signal: abortController.signal,
      dispose: () => {
        const current = this.wsDispatchAbortStates.get(ws)
        if (!current) {
          return
        }
        current.controllers.delete(abortController)
        if (current.controllers.size > 0) {
          return
        }
        this.wsDispatchAbortStates.delete(ws)
        ws.off('close', current.abortOnClose)
        ws.off('error', current.abortOnClose)
      }
    }
  }

  protected abortWebSocketDispatches(ws: WebSocket): void {
    const state = this.wsDispatchAbortStates.get(ws)
    if (!state) {
      return
    }
    this.wsDispatchAbortStates.delete(ws)
    ws.off('close', state.abortOnClose)
    ws.off('error', state.abortOnClose)
    for (const controller of state.controllers) {
      controller.abort()
    }
    state.controllers.clear()
  }

  /** Reads the pairing identity and serves it (or its failure) from here on. */
  protected loadPairingIdentity(storedKeyMatches = true): PairingIdentityInitialization {
    const identity = this.initializePairingIdentity(storedKeyMatches)
    this.deviceRegistry = identity.ok ? identity.deviceRegistry : null
    this.botShareDevices = identity.ok ? identity.botShareDevices : null
    this.e2eeKeypair = identity.ok ? identity.e2eeKeypair : null
    this.pairingInitializationFailure = identity.ok ? null : identity.failure
    return identity
  }

  // Restored owner pages can be published once discovery and the desktop proxy are live.
  activateDeviceRegistry(): void {
    if (
      !this.deviceRegistry ||
      !this.local.metadataOwnershipWatch ||
      this.stopping ||
      this.registryActive
    ) {
      return
    }
    this.registryActive = true
    this.deviceRegistry.setOnPairedDevicesChanged((change) => {
      if (!change.labelOnly) {
        this.runtime.republishClientHostedBrowserRows()
      }
      this.announcePairedDevicesChanged(change)
    })
    try {
      this.runtime.republishClientHostedBrowserRows()
    } catch (error) {
      console.error('[runtime] Failed to publish restored browser rows:', error)
    }
  }

  /** A paired-device change; RuntimeRpcMobileDevices also tells relayed servers. */
  protected announcePairedDevicesChanged(_change?: PairedDevicesChange): void {
    this.onPairedDevicesChanged?.()
  }

  private initializePairingIdentity(storedKeyMatches: boolean): PairingIdentityInitialization {
    if (this.local.keypair === undefined) {
      try {
        ensureServerIdentity(this.userDataPath)
        this.local.keypair = loadOrCreateE2EEKeypair(this.userDataPath)
      } catch (error) {
        console.error('[runtime] Failed to initialize the host identity:', error)
        this.local.keypair = null
      }
    }
    const e2eeKeypair = this.local.keypair
    if (!e2eeKeypair || !storedKeyMatches) {
      return {
        ok: false,
        failure: pairingUnavailable('e2ee_key_unavailable', E2EE_KEY_UNAVAILABLE_GUIDANCE)
      }
    }
    let deviceRegistry: DeviceRegistry
    try {
      deviceRegistry = new DeviceRegistry(this.userDataPath)
    } catch (error) {
      console.error('[runtime] Failed to initialize pairing registry:', error)
      return {
        ok: false,
        failure: pairingUnavailable(
          'device_registry_unavailable',
          DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE
        )
      }
    }
    // Read beside the registry, so an identity reset that wipes one wipes both.
    return {
      ok: true,
      deviceRegistry,
      botShareDevices: new BotShareDeviceStore(
        this.userDataPath,
        // Off, no teammate's device signs in or acts; its row stays stored.
        (grant) => teamSharingOn() && botSharedWithAccount(this.runtime.bots.list(), grant),
        () => this.deviceRegistry === deviceRegistry && !this.stopping
      ),
      e2eeKeypair
    }
  }
}
