import { botA2aIngress } from '../../../bots/a2a/bot-a2a-ingress'
import { registerBotA2a, stopBotA2a } from '../../../bots/a2a/bot-a2a-services'
import { randomBytes } from 'node:crypto'
import { forgetPeerViewPicks } from '../../../bots/team-share/teammate-peer-view-request'
import { placeUnshownLiveTerminalsBestEffort } from '../../terminal/adoption/unshown-live-terminal-placement'
import { eraseRpcMethods, isStreamingMethod } from '../core'
import { STREAMING_RPC_METHODS } from '../callers/declared-rpc-callers.generated'
import { RpcDispatcher } from '../dispatcher'
import {
  DEFAULT_LAZY_RPC_METHOD_GROUPS,
  EAGER_RPC_METHODS
} from '../methods/eager-rpc-method-registry'
import { errorResponse, type BuildRpcError } from '../responses/rpc-response'
import { ClientAdmission } from './client-admission'
import { ClientSocketEvents } from './client-socket-events'
import { ClientSockets } from './client-sockets'
import { DeviceRequests } from './device-requests'
import { LiveTransports } from './live-transports'
import { LocalRpcRequests } from './local-rpc-requests'
import { LongPollAdmission } from './long-poll-admission'
import { PairedDeviceContexts } from './paired-device-contexts'
import { createOwnerPairingAdminContext } from './pairing/pairing-offer-requests'
import { RUNTIME_METADATA_OWNERSHIP_POLL_MS } from './runtime-metadata-ownership-watch'
import { RuntimeMetadataPublication } from './runtime-metadata-publication'
import { RuntimeRpcLifecycle } from './runtime-rpc-lifecycle'
import { KEEPALIVE_INTERVAL_MS } from './runtime-rpc-long-poll'
import { DEFAULT_WS_PORT, type OrcaRuntimeRpcServerOptions } from './runtime-rpc-pairing-types'
import { RuntimeRpcStagedReplies } from './runtime-rpc-staged-replies'
import { ShareDeviceRequests } from './share-device-requests'
import { SharingCutoff } from './sharing-cutoff'
import { SocketBinaryStreams } from './socket-binary-streams'
import { WebSocketDispatchAborts } from './web-socket-dispatch-aborts'
import { WebSocketListener } from './websocket-listener'
import { WebSocketRequests } from './websocket-requests'
import { createPairingParts } from './pairing/pairing-parts'

export type RuntimeRpcParts = ReturnType<typeof createRuntimeRpcParts>

/** Builds the server's collaborators and hands each one the others it needs. */
export function createRuntimeRpcParts({
  runtime,
  userDataPath,
  pid = process.pid,
  platform = process.platform,
  enableWebSocket = false,
  wsPort = DEFAULT_WS_PORT,
  preferPinnedWsPort = false,
  requirePinnedWsPort = false,
  exposeNetworkByDefault = false,
  pinnedBindHost,
  serveNetworkSources,
  onRemoteRuntimeClientReady,
  webClientRoot,
  keepaliveIntervalMs = KEEPALIVE_INTERVAL_MS,
  metadataOwnershipPollMs = RUNTIME_METADATA_OWNERSHIP_POLL_MS,
  fenceUntilCommitted = false,
  methods
}: OrcaRuntimeRpcServerOptions) {
  const registeredMethods = methods ?? EAGER_RPC_METHODS
  const lazyGroups = methods ? [] : DEFAULT_LAZY_RPC_METHOD_GROUPS
  const dispatcher = new RpcDispatcher({ runtime, methods: registeredMethods, lazyGroups })
  // By declaration, so every subscription, current or future, is classified the same way.
  const streamingMethods = new Set([
    ...eraseRpcMethods(registeredMethods)
      .filter(isStreamingMethod)
      .map((method) => method.name),
    ...(methods ? [] : STREAMING_RPC_METHODS)
  ])
  const authToken = randomBytes(24).toString('hex')
  const buildError: BuildRpcError = (id, code, message) =>
    errorResponse(id, { runtimeId: runtime.parts.host.getRuntimeId() }, code, message)
  const admission = new ClientAdmission(fenceUntilCommitted, {
    runtimeId: () => runtime.parts.host.getRuntimeId(),
    isStreamingMethod: (method) => streamingMethods.has(method)
  })
  const longPolls = new LongPollAdmission()
  const transports = new LiveTransports()
  const metadata = new RuntimeMetadataPublication(
    { userDataPath, pid, authToken, pollIntervalMs: metadataOwnershipPollMs },
    { runtime, admission, transports }
  )

  const sockets: ClientSockets = new ClientSockets({
    admission,
    events: () => socketEvents,
    answerText: (socket, plaintext, reply, sendBinary) =>
      webSocketRequests.handle(
        plaintext,
        reply,
        sendBinary,
        undefined,
        socket.ws,
        socket.device.deviceToken ?? null,
        socket
      ),
    receiveBinary: (bytes, ws, socket) => binaryStreams.receive(bytes, ws, socket)
  })
  const pairing = createPairingParts({
    runtime,
    userDataPath,
    enableWebSocket,
    servesWebClient: Boolean(webClientRoot),
    transports,
    sockets,
    listener: () => listener
  })
  const {
    accountPhones,
    desktopClients,
    identity,
    notices,
    offers,
    pairedDevices,
    phoneCredentials,
    relayPairing,
    serverRelay,
    teammateDevices
  } = pairing
  const binaryStreams = new SocketBinaryStreams({
    admission,
    sockets,
    serverRelay,
    cleanupSubscriptions: (connectionId) =>
      runtime.parts.events.subscriptions.cleanupForConnection(connectionId)
  })
  const listener: WebSocketListener = new WebSocketListener(
    {
      enableWebSocket,
      port: wsPort,
      preferPinnedPort: preferPinnedWsPort,
      requirePinnedPort: requirePinnedWsPort,
      exposeNetworkByDefault,
      pinnedBindHost: pinnedBindHost ?? null,
      networkSources: serveNetworkSources ?? null,
      webClientRoot,
      userDataPath
    },
    {
      identity,
      admission,
      sockets,
      transports,
      metadata,
      handleHttp: botA2aIngress(runtime, (work) => admission.trackRequest(work))
    }
  )

  const dispatchAborts = new WebSocketDispatchAborts()
  const stagedReplies = new RuntimeRpcStagedReplies(() => runtime.parts.host.getRuntimeId())
  const localRequests = new LocalRpcRequests({
    authToken,
    admission,
    longPolls,
    dispatcher,
    buildError,
    ownerPairingAdmin: () =>
      createOwnerPairingAdminContext({
        server: offers,
        listDevices: () => pairedDevices.list(),
        revokeDevice: (deviceId) => pairedDevices.revoke(deviceId),
        setOriginClientInstance: (deviceId, id) =>
          identity.deviceRegistry?.setOriginClientInstance(deviceId, id),
        onOfferCreated: (notification) => notices.notifyDesktop(notification)
      })
  })
  const deviceRequests = new DeviceRequests({
    dispatcher,
    longPolls,
    dispatchAborts,
    stagedReplies,
    sockets,
    binaryStreams,
    relayPairing,
    buildError
  })
  const shareRequests = new ShareDeviceRequests({
    identity,
    teammateDevices,
    stagedReplies,
    deviceRequests,
    dispatcher,
    runtime,
    buildError
  })
  const pairedDeviceContexts = new PairedDeviceContexts({
    identity,
    desktopClients,
    notices,
    accountPhones,
    serverRelay,
    delegatedPhones: pairing.delegatedPhones,
    sockets,
    transports,
    pairedDevices,
    removeDevices: pairing.removeDevices,
    offers: { ...offers, pairingAddress: serveNetworkSources?.pairingAddress ?? null }
  })
  const webSocketRequests = new WebSocketRequests({
    identity,
    accountPhones,
    stagedReplies,
    serverRelay,
    shareRequests,
    deviceRequests,
    pairedDeviceContexts,
    dispatcher,
    runtime,
    workspaces: runtime.parts.workspaces,
    buildError
  })
  const socketEvents = new ClientSocketEvents({
    accountPhones,
    teammateDevices,
    sourceRecorder: pairing.sourceRecorder,
    notices,
    relayPairing,
    serverRelay,
    dispatchAborts,
    stagedReplies,
    binaryStreams,
    desktopClients,
    remoteClientReady: onRemoteRuntimeClientReady,
    placeUnshownTerminals: () => void placeUnshownLiveTerminalsBestEffort(runtime.parts.queries),
    forgetPeerViewPicks: (device) => forgetPeerViewPicks(runtime, device),
    sidebar: runtime.parts.sidebar,
    runtime
  })

  const sharingCutoff = new SharingCutoff({ sockets, phoneCredentials, runtime })
  registerBotA2a(runtime, userDataPath, () => !admission.isFenced && transports.isServing)
  const lifecycle = new RuntimeRpcLifecycle(
    { userDataPath, pid, platform, enableWebSocket, keepaliveIntervalMs },
    {
      runtime,
      localRequests,
      identity,
      listener,
      sockets,
      transports,
      metadata,
      phoneCredentials,
      serverRelay,
      sharingCutoff,
      stopBotA2a: () => stopBotA2a(runtime)
    }
  )

  return {
    ...pairing,
    admission,
    binaryStreams,
    dispatcher,
    lifecycle,
    listener,
    metadata,
    pairedDeviceContexts,
    shareRequests,
    sharingCutoff,
    sockets,
    transports,
    webSocketRequests
  }
}
