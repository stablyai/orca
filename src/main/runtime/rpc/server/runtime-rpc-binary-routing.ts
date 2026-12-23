import { teamSharingOn } from '../../../bots/team-share/team-sharing-switch'
import type { WebSocket } from 'ws'
import type { TerminalStreamFrame } from '../../../../shared/terminal/stream/terminal-stream-protocol'
import { DeviceRegistry } from './pairing/device-registry'
import { isPairedMobileDevice, isPairedRemoteClientDevice } from './pairing/device-entry'
import { hasPersistedPairedRemoteClients } from './pairing/device-registry-file-read'
import type { PairedDevicesChange } from './pairing/device-registry-store'
import { BotShareDeviceStore } from './pairing/bot-share-device-store'
import { botSharedWithAccount } from '../../../bots/team-share/bot-share-access'
import { loadOrCreateE2EEKeypair, type E2EEKeypair } from './pairing/e2ee-keypair'
import { ensureHostInstanceIdentity, type HostIdentityOutcome } from '../../host-instance-identity'
import { RuntimeRpcState } from './runtime-rpc-state'
import { isIdleExemptBinaryFrame } from '../mobile/mobile-socket-idle-passive'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import { RuntimeBinaryChannels } from './runtime-binary-channels'
import {
  DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE,
  E2EE_KEY_UNAVAILABLE_GUIDANCE,
  pairingUnavailable,
  type OrcaRuntimeRpcServerOptions,
  type PairingIdentityInitialization
} from './runtime-rpc-pairing-types'

export class RuntimeRpcBinaryRouting extends RuntimeRpcState {
  constructor(options: OrcaRuntimeRpcServerOptions) {
    super(options)
    this.runtime.setHasPairedRemoteClients?.((scope) => {
      // A phone paired on this computer (a simulator) still shows terminal previews.
      const matches = scope === 'mobile' ? isPairedMobileDevice : isPairedRemoteClientDevice
      return this.deviceRegistry
        ? this.deviceRegistry.listDevices({ fresh: true }).some(matches)
        : this.enableWebSocket && !this.pairingInitializationFailure
          ? hasPersistedPairedRemoteClients(this.userDataPath, matches)
          : false
    })
  }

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

  protected registerBrowserTunnelFrameHandler(
    connectionId: string | undefined,
    handler: (bytes: Uint8Array<ArrayBufferLike>) => void
  ): () => void {
    return this.binaryMessageRouter.registerBrowserTunnel(connectionId, handler)
  }

  // One call's registrars, bound to its connection: the router owns the connection these attach to.
  protected connectionBinaryRegistrars(connectionId: string | undefined) {
    return {
      registerBinaryStreamHandler: (
        streamId: number,
        handler: (frame: TerminalStreamFrame) => void
      ) => this.registerBinaryStreamHandler(connectionId, streamId, handler),
      registerBinaryMessageHandler: (handler: (bytes: Uint8Array<ArrayBufferLike>) => void) =>
        this.registerBinaryMessageHandler(connectionId, handler),
      registerBrowserTunnelFrameHandler: (handler: (bytes: Uint8Array<ArrayBufferLike>) => void) =>
        this.registerBrowserTunnelFrameHandler(connectionId, handler)
    }
  }

  /** Binary frames are client data (terminal input, uploads), so they are use on every socket;
   *  a passive socket's channel Close ends a stream and is not. */
  protected handleWebSocketBinaryMessage(
    bytes: Uint8Array<ArrayBufferLike>,
    ws: WebSocket,
    socket?: Pick<AuthenticatedMobileSocket, 'clientCapabilities'>
  ): void {
    if (this.idleStopFenced || this.candidateFenced) {
      return
    }
    if (!isIdleExemptBinaryFrame(socket, bytes)) {
      this.lastClientRequestAt = Date.now()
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
  protected loadPairingIdentity(): PairingIdentityInitialization {
    const identity = this.initializePairingIdentity()
    this.deviceRegistry = identity.ok ? identity.deviceRegistry : null
    this.botShareDevices = identity.ok ? identity.botShareDevices : null
    this.e2eeKeypair = identity.ok ? identity.e2eeKeypair : null
    this.pairingInitializationFailure = identity.ok ? null : identity.failure
    this.deviceRegistry?.setOnPairedDevicesChanged((change) => {
      if (!change.labelOnly) {
        this.runtime.republishClientHostedBrowserRows()
      }
      this.announcePairedDevicesChanged(change)
    })
    this.runtime.republishClientHostedBrowserRows()
    return identity
  }

  /** A paired-device change; RuntimeRpcMobileDevices also tells relayed servers. */
  protected announcePairedDevicesChanged(_change?: PairedDevicesChange): void {
    this.onPairedDevicesChanged?.()
  }

  protected initializePairingIdentity(): PairingIdentityInitialization {
    try {
      logHostIdentityOutcome(ensureHostInstanceIdentity(this.userDataPath))
    } catch (error) {
      // A rotation that started but could not finish must not be served; the next start finishes it.
      console.error('[runtime] Failed to finish rotating the pairing identity:', error)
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
    let e2eeKeypair: E2EEKeypair
    try {
      e2eeKeypair = loadOrCreateE2EEKeypair(this.userDataPath)
    } catch (error) {
      console.error('[runtime] Failed to initialize E2EE identity:', error)
      return {
        ok: false,
        failure: pairingUnavailable('e2ee_key_unavailable', E2EE_KEY_UNAVAILABLE_GUIDANCE)
      }
    }
    // Read beside the registry, so an identity reset that wipes one wipes both.
    return {
      ok: true,
      deviceRegistry,
      botShareDevices: new BotShareDeviceStore(
        this.userDataPath,
        // Off, no teammate's device signs in or acts; its row stays stored.
        (device) =>
          teamSharingOn() &&
          botSharedWithAccount(this.runtime.bots.list(), device) &&
          !this.runtime.phoneAccess?.teammates.hasEnded(device.accountPhone?.sessionId ?? '')
      ),
      e2eeKeypair
    }
  }
}

function logHostIdentityOutcome(outcome: HostIdentityOutcome): void {
  if (outcome.kind === 'kept') {
    console.error(
      '[runtime] Could not apply ORCA_INSTANCE_ID; serving the existing pairing identity unchanged. Orca retries on the next start.',
      outcome.error
    )
  } else if (outcome.kind === 'rotated' && outcome.reason === 'instance_changed') {
    // Loud on purpose: a value that changes on every start would un-pair clients each time.
    console.error(
      '[runtime] ORCA_INSTANCE_ID differs from the value recorded with this pairing identity, so Orca created a new identity and removed all paired devices. Clients must pair with this host again. If this host was not copied, set ORCA_INSTANCE_ID to a value that stays the same across restarts.'
    )
  } else if (outcome.kind === 'rotated') {
    console.error(
      '[runtime] Finished an interrupted pairing identity rotation. Clients must pair with this host again.'
    )
  }
}
