import { randomUUID } from 'node:crypto'
import type { Socket } from 'node:net'
import { DaemonAbandonedProfileWatch } from './daemon-abandoned-profile-watch'
import { DaemonClientConnections } from './daemon-client-connections'
import { createDaemonSessionStreams } from './daemon-session-streams'
import type { BackgroundTransientFactRelay } from '../transport/stream/daemon-background-transient-facts'
import type { DaemonStreamDataBatcher } from '../transport/stream/daemon-stream-data-batcher'
import { DaemonEndpointLifecycle } from '../endpoint/publication/daemon-endpoint-lifecycle'
import { createNoopDaemonFileLog, type DaemonFileLog } from '../observability/daemon-file-log'
import { DaemonPtySpawnPreparations } from './daemon-pty-spawn-preparations'
import type { DaemonRequestRouter } from './daemon-request-router'
import { answerProviderRequest } from './daemon-provider-requests'
import type { ProviderRelayHost } from '../provider-relay/provider-relay-host'
import { answerProviderRelayRequest } from '../provider-relay/provider-relay-requests'
import { createDaemonProviderRelays } from '../provider-relay/daemon-provider-relays'
import { DaemonServerLifecycle } from './daemon-server-lifecycle'
import type { DaemonServerOptions } from './daemon-server-options'
import type { DaemonSessionAttachments } from './daemon-session-attachments'
import {
  daemonClientBacklogSampler,
  startDaemonStreamBacklogProbe
} from '../transport/stream/daemon-stream-backlog-probe'
import { DaemonTerminalAdmission } from './daemon-terminal-admission'
import { TerminalHistorySeedTransferRegistry } from '../history/seed-transfer/terminal-history-seed-transfer-registry'
import { TerminalHost } from '../terminal-host/terminal-host'
import { DaemonAutomaticWorkGuard } from '../admission/daemon-automatic-work-guard'
import { answerAutomaticWorkRequest } from '../admission/daemon-automatic-work-protocol'
import { HostTerminalPolicy } from '../admission/host-terminal-policy'
import { answerTerminalLimitRequest } from './daemon-terminal-limit-protocol'
import {
  CLEAN_DISCONNECT_PROTOCOL_VERSION,
  PROTOCOL_VERSION
} from '../protocol/daemon-protocol-version'
import type { DaemonRequest } from '../protocol/daemon-rpc-contract'
import { sendDaemonTransientFact } from './daemon-transient-fact-delivery'
import { checkPtySpawnHealth } from '../pty-subprocess/pty-subprocess'
import { answerDaemonControlRequest } from './daemon-control-request'
import { DaemonHandoverController } from './daemon-handover-requests'
import {
  buildDaemonHandoverContext,
  createDaemonServerRequestRouter,
  disposeDaemonServerResources
} from './daemon-server-disposal'
import { errorMessage } from '../../../shared/errors/error-message'

export class DaemonServer {
  private static readonly INITIAL_ADOPTION_TIMEOUT_MS = 2 * 60 * 1000

  private readonly log: DaemonFileLog
  readonly automaticWork: DaemonAutomaticWorkGuard
  readonly host: TerminalHost
  private readonly transientFactRelay: BackgroundTransientFactRelay
  private readonly streamDataBatcher: DaemonStreamDataBatcher
  private readonly attachments: DaemonSessionAttachments
  private readonly historySeedTransfers = new TerminalHistorySeedTransferRegistry()
  private readonly preparations: DaemonPtySpawnPreparations
  private readonly connections: DaemonClientConnections
  private readonly endpoint: DaemonEndpointLifecycle
  private readonly lifecycle: DaemonServerLifecycle
  private readonly abandonedProfile: DaemonAbandonedProfileWatch
  private readonly admission: DaemonTerminalAdmission
  private readonly requestRouter: DaemonRequestRouter
  private readonly providerWork: Parameters<typeof answerProviderRequest>[3]
  private readonly relays: ProviderRelayHost
  private stopStreamBacklogProbe: () => void = () => {}
  private readonly terminalPolicy: HostTerminalPolicy
  private readonly daemonNonce: string
  private readonly handover: DaemonHandoverController
  private readonly handoverCtx: ReturnType<typeof buildDaemonHandoverContext>

  constructor(options: DaemonServerOptions) {
    this.log = options.log ?? createNoopDaemonFileLog()
    this.terminalPolicy = options.terminalLimitPolicy ?? new HostTerminalPolicy()
    this.automaticWork = new DaemonAutomaticWorkGuard({
      markerPath: options.automaticWorkMarkerPath,
      hostTerminalLedgerDir: options.hostTerminalLedgerDir,
      terminalPolicy: this.terminalPolicy,
      mode: options.spawnAdmission ?? 'observe',
      log: this.log,
      listSessions: () => this.host.listSessions(),
      ownsEndpoint: () => !this.endpoint.lost && !this.handover.isRetired
    })
    this.host = new TerminalHost({
      spawnSubprocess: options.spawnSubprocess,
      spawnGate: this.automaticWork.gate,
      reportReadinessEvent: (event, details) => this.log.log(event, details),
      onSessionReaped: (sessionId) => {
        this.attachments.release(sessionId)
        this.transientFactRelay.onSessionExit(sessionId)
        this.streamDataBatcher.refreshSessionDroppability(sessionId)
        options.onPtySessionExit?.(sessionId)
        this.lifecycle.reevaluateIdleShutdown()
      },
      onSessionForegroundChange: (sessionId) =>
        sendDaemonTransientFact(this.attachments, this.streamDataBatcher, sessionId, {
          kind: 'foreground-changed'
        })
    })
    const streams = createDaemonSessionStreams({
      host: this.host,
      connections: () => this.connections,
      log: this.log
    })
    this.attachments = streams.attachments
    this.transientFactRelay = streams.transientFactRelay
    this.streamDataBatcher = streams.streamDataBatcher
    this.preparations = new DaemonPtySpawnPreparations(
      options.preparePtySpawn ?? (() => Promise.resolve())
    )
    const protocolVersion = options.protocolVersion ?? PROTOCOL_VERSION
    this.handover = new DaemonHandoverController(protocolVersion)
    const hasIdentity = protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION
    const launchNonce = options.launchNonce ?? (hasIdentity ? randomUUID() : null)
    const startedAtMs =
      options.startedAtMs ?? (hasIdentity ? Date.now() - process.uptime() * 1000 : null)
    this.daemonNonce = launchNonce ?? randomUUID()
    const token = randomUUID()
    const canAdmit = () => this.lifecycle.isAcceptingWork() && this.handover.acceptsNewWork
    const acceptsWork = () => canAdmit() && !this.endpoint.hasLostOwnership()
    this.providerWork = {
      providerSpawn: options.providerSpawn === true,
      acceptsProviderWork: acceptsWork
    }
    const relays = createDaemonProviderRelays({
      ...options,
      protocolVersion,
      daemonInstance: launchNonce,
      acceptsWork,
      onLiveCountChanged: () => this.lifecycle.reevaluateIdleShutdown(),
      log: this.log
    })
    this.relays = relays.relays
    const clearClient = (clientId: string, dropTransfers: boolean, detach: boolean): void => {
      this.preparations.cancelForClient(clientId)
      if (dropTransfers) {
        this.historySeedTransfers.clearOwner(clientId)
        this.handover.onClientDisconnected(clientId)
      }
      this.streamDataBatcher.clear(clientId)
      if (detach) {
        this.attachments.detachClientSessions(clientId)
      }
    }
    this.connections = new DaemonClientConnections({
      token,
      protocolVersion,
      identity: {
        launchNonce,
        startedAtMs,
        entryPath: options.entryPath ?? null,
        appVersion: options.appVersion ?? null,
        spawnerExecPath: options.spawnerExecPath ?? null,
        ...(this.providerWork.providerSpawn ? { providerSpawn: true as const } : {}),
        ...relays.identity
      },
      log: this.log,
      streamDataBatcher: this.streamDataBatcher,
      isAcceptingWork: () => this.lifecycle.isAcceptingWork(),
      isRetainedForChats: () => this.handover.isDrainingForRelays,
      onTransportChanged: () => this.lifecycle.reevaluateIdleShutdown(),
      onConnectionAccepted: () => this.lifecycle.onConnectionAccepted(),
      onAuthenticatedPair: () => {
        options.onAuthenticatedClientPair?.()
        // A chat reconnect cannot cancel retirement after terminal ownership moved.
        if (!this.handover.isDrainingForRelays) {
          this.lifecycle.onAuthenticatedPair()
        }
      },
      onLastAuthenticatedClientDisconnected: () => {
        this.lifecycle.onLastAuthenticatedClientDisconnected()
        this.abandonedProfile.start()
      },
      onControlRequest: (socket, clientId, request) => {
        // Unhandled request rejections are fatal to the daemon.
        this.handleRequest(socket, clientId, request).catch((error: unknown) => {
          this.log.log('client-request-failed', {
            error: errorMessage(error)
          })
        })
      },
      onControlReplaced: (clientId) => clearClient(clientId, true, false),
      onClientDisconnected: (clientId) => clearClient(clientId, true, true),
      onStreamDisconnected: (clientId) => clearClient(clientId, false, true)
    })
    this.endpoint = new DaemonEndpointLifecycle({
      socketPath: options.socketPath,
      tokenPath: options.tokenPath,
      pidPath: options.pidPath ?? null,
      launchNonce,
      token,
      publishEndpointOwnership: options.publishEndpointOwnership ?? (() => {}),
      log: this.log,
      isServing: () => this.lifecycle.isAcceptingWork(),
      onOwnershipLost: () => {
        this.lifecycle.onEndpointOwnershipLost()
        this.abandonedProfile.start()
      }
    })
    this.abandonedProfile = new DaemonAbandonedProfileWatch({
      tokenPath: () => this.endpoint.tokenPath,
      endpointLost: () => this.endpoint.lost,
      headlessTestProfile:
        process.env.ORCA_E2E_HEADLESS === '1' ? process.env.ORCA_E2E_USER_DATA_DIR : undefined,
      canRetire: () => this.hasNoClients() && this.admission.inFlight === 0 && !this.handover.busy,
      onAbandoned: () => {
        this.log.log('shutdown', { reason: 'profile-folder-gone' })
        this.lifecycle.finishRpcShutdownWithoutReply(this.lifecycle.beginOrdinaryShutdownFence())
      }
    })
    const lifecycleClock = options.initialAdoptionTestConfig?.clock ?? {
      setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms).unref(),
      clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      now: () => Date.now()
    }
    this.lifecycle = new DaemonServerLifecycle({
      protocolVersion,
      initialAdoptionTimeoutMs:
        options.initialAdoptionTestConfig?.timeoutMs ?? DaemonServer.INITIAL_ADOPTION_TIMEOUT_MS,
      clock: lifecycleClock,
      endpoint: this.endpoint,
      log: this.log,
      isIdle: () => this.isIdle(),
      disposeResources: () => this.disposeResources(),
      onIdleShutdown: options.onIdleShutdown ?? (() => {}),
      onRpcShutdown: options.onRpcShutdown ?? (() => {}),
      onShutdownRequested: options.onShutdownRequested ?? (() => {}),
      onParkWithoutExit: options.onParkWithoutExit
    })
    this.admission = new DaemonTerminalAdmission({
      host: this.host,
      connections: this.connections,
      endpoint: this.endpoint,
      preparations: this.preparations,
      attachments: this.attachments,
      historySeedTransfers: this.historySeedTransfers,
      transientFactRelay: this.transientFactRelay,
      streamDataBatcher: this.streamDataBatcher,
      log: this.log,
      isAcceptingWork: canAdmit,
      requestEndpointRetirement: () => this.endpoint.requestRetirementForLoss(),
      reevaluateIdleShutdown: () => this.lifecycle.reevaluateIdleShutdown(),
      hostTerminalUsage: () => this.automaticWork.gate.hostTerminalUsage()
    })
    const routerDeps = {
      host: this.host,
      connections: this.connections,
      lifecycle: this.lifecycle,
      admission: this.admission,
      preparations: this.preparations,
      attachments: this.attachments,
      historySeedTransfers: this.historySeedTransfers,
      transientFactRelay: this.transientFactRelay,
      streamDataBatcher: this.streamDataBatcher,
      ptySpawnHealthCheck: options.ptySpawnHealthCheck ?? checkPtySpawnHealth,
      log: this.log,
      relays: this.relays
    }
    this.requestRouter = createDaemonServerRequestRouter(routerDeps)
    const deps = {
      host: routerDeps.host,
      connections: routerDeps.connections,
      admission: routerDeps.admission,
      relays: routerDeps.relays,
      lifecycle: routerDeps.lifecycle,
      log: routerDeps.log,
      streamDataBatcher: routerDeps.streamDataBatcher,
      endpoint: this.endpoint,
      launchEndpoint: options
    }
    this.handoverCtx = buildDaemonHandoverContext(deps, this.automaticWork)
    this.stopStreamBacklogProbe = startDaemonStreamBacklogProbe(
      daemonClientBacklogSampler(this.connections, this.streamDataBatcher, this.transientFactRelay)
    )
  }

  async start(): Promise<void> {
    await this.terminalPolicy.start((event, details) => this.log.log(event, details))
    if (!this.lifecycle.isAcceptingWork()) {
      return
    }
    try {
      await this.lifecycle.start((socket) => this.connections.accept(socket))
    } catch (error) {
      this.terminalPolicy.dispose()
      throw error
    }
    this.automaticWork.start()
  }

  shutdown = (): Promise<void> => this.lifecycle.shutdown()

  private hasNoClients(): boolean {
    return this.connections.transportCount === 0 && this.connections.size === 0
  }

  private isIdle(): boolean {
    return (
      this.admission.inFlight === 0 &&
      !this.handover.busy &&
      !this.host.hasLiveSessions() &&
      (this.endpoint.lost || this.hasNoClients() || this.handover.isDrainingForRelays) &&
      this.relays.idle()
    )
  }

  private disposeResources = (): Promise<void> => {
    this.abandonedProfile.stop()
    return disposeDaemonServerResources({
      terminalPolicy: this.terminalPolicy,
      endpoint: this.endpoint,
      stopStreamBacklogProbe: this.stopStreamBacklogProbe,
      transientFactRelay: this.transientFactRelay,
      preparations: this.preparations,
      host: this.host,
      relays: this.relays,
      log: this.log,
      streamDataBatcher: this.streamDataBatcher,
      historySeedTransfers: this.historySeedTransfers,
      automaticWork: this.automaticWork,
      connections: this.connections
    })
  }

  private handleRequest = (socket: Socket, clientId: string, request: DaemonRequest) =>
    answerDaemonControlRequest(
      socket,
      request,
      async () =>
        answerTerminalLimitRequest(
          request,
          this.terminalPolicy,
          this.daemonNonce,
          this.providerWork.acceptsProviderWork,
          this.automaticWork.gate.readHostTerminalOccupancy
        ) ??
        answerProviderRequest(request, this.connections.get(clientId), socket, this.providerWork) ??
        answerProviderRelayRequest(request, this.connections.get(clientId), socket, this.relays) ??
        answerAutomaticWorkRequest(request, this.automaticWork, this.endpoint, this.daemonNonce) ??
        this.handover.answer(request, clientId, this.handoverCtx) ??
        this.requestRouter.route(clientId, request),
      () => this.lifecycle.startPendingShutdownReply(clientId, request.id)
    )
}
