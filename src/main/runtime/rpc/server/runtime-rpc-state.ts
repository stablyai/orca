import { RuntimeRpcLocalServer } from './runtime-rpc-lifecycle'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { WebSocket } from 'ws'
import type { DeviceRegistry } from './pairing/device-registry'
import type { BotShareDeviceStore } from './pairing/bot-share-device-store'
import { RuntimeClientConnectionLog } from './runtime-rpc-client-connection-log'
import type { E2EEKeypair } from './pairing/e2ee-keypair'
import type { DesktopPairingNotification } from '../../../../shared/remote-runtime/pairing/desktop-pairing-notification'
import type { RuntimeHostDescriptor } from '../../../../shared/remote-runtime/host-status/runtime-host-descriptor'
import type { UnpairedDeviceAuthThrottle } from '../mobile/unpaired-device-auth-throttle'
import type { AuthenticatedMobileSocket, MobileSocketWiring } from '../mobile/mobile-socket-wiring'
import {
  isIdleExemptControlMessage,
  isIdlePassiveControlSocket,
  isIdlePassiveSocket
} from '../mobile/mobile-socket-idle-passive'
import type { MobileDesktopRelay } from '../../mobile-desktop-relay/mobile-desktop-relay'
import type { MobileRelayHostCatalog } from '../../mobile-desktop-relay/mobile-relay-host-catalog'
import { RelayRevokeOutbox } from '../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import { PushUnregisterOutbox } from '../../push/push-unregister-outbox'
import { BotSharePhoneCredentialOutbox } from '../../../bots/team-share/bot-share-phone-credentials'
import { teamSharingOn } from '../../../bots/team-share/team-sharing-switch'
import { RuntimeBinaryMessageRouter } from './runtime-binary-message-router'
import {
  type MobileRelayPairingOfferInFlight,
  type MobileRelayPairingProvider,
  type OrcaRuntimeRpcServerOptions,
  type PairingOfferUnavailable,
  DEFAULT_WS_PORT
} from './runtime-rpc-pairing-types'
import { RelayedRuntimeClients } from '../../mobile-desktop-relay/relayed-runtime-clients'
import { DeclaredDesktopClients } from './pairing/declared-desktop-clients'
import { AuthenticatedSourceRecorder } from './network-source-policy-store'
import type { ServeNetworkSourceOptions } from './serve-network-source-policy'
import type { WebSocketSourceGuard } from '../transports/websocket/source-admission/ws-network-source-guard'

export class RuntimeRpcState {
  protected readonly runtime: OrcaRuntimeService
  protected readonly dispatcher: RuntimeRpcLocalServer['dispatcher']
  protected readonly transports: RuntimeRpcLocalServer['transports']
  protected readonly buildError: RuntimeRpcLocalServer['buildError']
  protected readonly admitLongPoll: RuntimeRpcLocalServer['admitLongPoll']
  protected readonly releaseLongPoll: RuntimeRpcLocalServer['releaseLongPoll']
  protected readonly local: RuntimeRpcLocalServer
  protected readonly userDataPath: string
  protected readonly enableWebSocket: boolean
  protected readonly wsPort: number
  protected readonly preferPinnedWsPort: boolean
  protected readonly requirePinnedWsPort: boolean
  protected readonly exposeNetworkByDefault: boolean
  protected readonly pinnedBindHost: string | null
  protected readonly serveNetworkSources: ServeNetworkSourceOptions | null
  protected readonly onRemoteRuntimeClientReady: OrcaRuntimeRpcServerOptions['onRemoteRuntimeClientReady']
  protected webSocketSourceGuard: WebSocketSourceGuard | null = null
  protected readonly webClientRoot: string | undefined
  // Track actual WS bind host for pairing exposure transitions (STA-2370).
  protected wsBoundHost: string | null = null
  // Share one pending rebind across concurrent pairing offers (STA-2370).
  protected networkExposurePromise: Promise<void> | null = null
  // Stop fences new exposure and waits pending rebind before taking transport snapshots (STA-2370).
  protected stopping = false
  protected readonly relayRevokeOutbox: RelayRevokeOutbox
  protected readonly pushUnregisterOutbox: PushUnregisterOutbox
  protected readonly phoneCredentialOutbox: BotSharePhoneCredentialOutbox
  protected deviceRegistry: DeviceRegistry | null = null
  protected botShareDevices: BotShareDeviceStore | null = null
  protected e2eeKeypair: E2EEKeypair | null = null
  protected hostDescriptor: RuntimeHostDescriptor | null = null
  protected pairingInitializationFailure: PairingOfferUnavailable | null = null
  protected mobileSocketWiring: MobileSocketWiring | null = null
  protected clientConnectionLog: RuntimeClientConnectionLog | null = null
  // Rebind swaps transports inside session wiring so captured relay sockets remain attached.
  protected detachWebSocketWiring: (() => void) | null = null
  protected mobileRelayPairingProvider: MobileRelayPairingProvider | null = null
  // Why nullable: launch sets both for every runtime process; in-process test servers may not.
  protected mobileDesktopRelay: MobileDesktopRelay | null = null
  protected mobileRelayHostCatalog: MobileRelayHostCatalog | null = null
  protected readonly declaredDesktopClients = new DeclaredDesktopClients()
  protected readonly relayedRuntimeClients = new RelayedRuntimeClients()
  protected readonly authenticatedSourceRecorder: AuthenticatedSourceRecorder
  // Why: lets an automatic mint install a provider whose launch-time construction failed.
  protected mobileRelayPairingProviderInstaller: (() => Promise<unknown>) | null = null
  protected mobileRelayPairingOfferQueue: Promise<void> = Promise.resolve()
  protected mobileRelayPairingOfferInFlight: MobileRelayPairingOfferInFlight | null = null
  protected mobilePairingOfferGeneration = 0
  protected onUnpairedDeviceAuthFailure: (() => void) | null = null
  protected onDesktopPairingNotification:
    | ((notification: DesktopPairingNotification) => void)
    | null = null

  protected emitDesktopPairingNotification(notification: DesktopPairingNotification): void {
    try {
      this.onDesktopPairingNotification?.(notification)
    } catch (error) {
      console.error('[runtime] Failed to report desktop pairing notification:', error)
    }
  }
  protected onPairedDevicesChanged: (() => void) | null = null
  protected unpairedDeviceAuthThrottle: UnpairedDeviceAuthThrottle | null = null
  protected readonly binaryMessageRouter = new RuntimeBinaryMessageRouter()
  protected readonly wsDispatchAbortStates = new Map<
    WebSocket,
    { controllers: Set<AbortController>; abortOnClose: () => void }
  >()

  constructor(options: OrcaRuntimeRpcServerOptions, local = new RuntimeRpcLocalServer(options)) {
    this.local = local
    this.dispatcher = local.dispatcher
    this.transports = local.transports
    this.buildError = local.buildError.bind(local)
    this.admitLongPoll = local.admitLongPoll.bind(local)
    this.releaseLongPoll = local.releaseLongPoll.bind(local)
    const {
      runtime,
      userDataPath,
      enableWebSocket = false,
      wsPort = DEFAULT_WS_PORT,
      preferPinnedWsPort = false,
      requirePinnedWsPort = false,
      exposeNetworkByDefault = false,
      pinnedBindHost,
      serveNetworkSources,
      onRemoteRuntimeClientReady,
      webClientRoot
    } = options
    this.runtime = runtime
    this.userDataPath = userDataPath
    this.enableWebSocket = enableWebSocket
    this.wsPort = wsPort
    this.preferPinnedWsPort = preferPinnedWsPort
    this.requirePinnedWsPort = requirePinnedWsPort
    this.exposeNetworkByDefault = exposeNetworkByDefault
    this.pinnedBindHost = pinnedBindHost ?? null
    this.serveNetworkSources = serveNetworkSources ?? null
    this.onRemoteRuntimeClientReady = onRemoteRuntimeClientReady
    this.webClientRoot = webClientRoot
    this.relayRevokeOutbox = new RelayRevokeOutbox(userDataPath)
    this.pushUnregisterOutbox = new PushUnregisterOutbox(userDataPath)
    this.phoneCredentialOutbox = new BotSharePhoneCredentialOutbox(
      userDataPath,
      () => this.runtime.getConnectorCloud(),
      teamSharingOn
    )
    this.authenticatedSourceRecorder = new AuthenticatedSourceRecorder(userDataPath)
  }

  protected noteRemoteRuntimeClientReady(socket: AuthenticatedMobileSocket): void {
    const observer = this.onRemoteRuntimeClientReady
    if (!observer) {
      return
    }
    const {
      device: { pairingReach },
      transport
    } = socket
    if (
      pairingReach !== 'this-computer' &&
      (transport.transport === 'relay' ||
        transport.offComputer ||
        (pairingReach === 'network' && observer.includeForwardedPairings))
    ) {
      observer.notify()
    }
  }

  /** A passive watcher's requests are not use either, or opening one would reset the idle clock.
   *  A passive control socket's are, except its heartbeat, declarations and streams. */
  protected trackSocketRequest(
    socket: Pick<AuthenticatedMobileSocket, 'clientCapabilities'>,
    plaintext: string,
    reply: (response: string) => void,
    work: () => Promise<void>
  ): Promise<void> {
    if (this.local.idleStopFenced || this.local.candidateFenced) {
      reply(JSON.stringify(this.local.idleStopRefusal(plaintext)))
      return Promise.resolve()
    }
    if (
      isIdlePassiveSocket(socket) ||
      (isIdlePassiveControlSocket(socket) &&
        isIdleExemptControlMessage(plaintext, (method) => this.local.streamingMethods.has(method)))
    ) {
      return work()
    }
    return this.local.trackClientRequest(work)
  }

  /** A fenced candidate accepts no connection: the handshake alone would start client-visible work. */
  protected webSocketSourceGuardOption(): { sourceGuard?: WebSocketSourceGuard } {
    const guard = this.webSocketSourceGuard
    if (!this.local.candidateFenced) {
      return guard ? { sourceGuard: guard } : {}
    }
    return {
      sourceGuard: {
        admit: (address) => !this.local.candidateFenced && (guard?.admit(address) ?? true)
      }
    }
  }

  /** One log per socket wiring: a relay close that lands after stop must not touch a later session's counts. */
  protected startClientConnectionLog(): RuntimeClientConnectionLog {
    this.clientConnectionLog?.close()
    this.clientConnectionLog = new RuntimeClientConnectionLog()
    return this.clientConnectionLog
  }
}
