import { randomUUID } from 'node:crypto'
import type { Socket } from 'node:net'
import { setImmediate as waitForImmediate } from 'node:timers/promises'
import { DaemonEndpointLifecycle } from '../endpoint/publication/daemon-endpoint-lifecycle'
import { DaemonHealthRequests } from '../health/daemon-health-requests'
import { createNoopDaemonFileLog, type DaemonFileLog } from '../observability/daemon-file-log'
import {
  CLEAN_DISCONNECT_PROTOCOL_VERSION,
  PROTOCOL_VERSION
} from '../protocol/daemon-protocol-version'
import type { DaemonRequest } from '../protocol/daemon-rpc-contract'
import { createDaemonProviderRelays } from '../provider-relay/daemon-provider-relays'
import { stopProviderRelaysForCompleteQuit } from '../provider-relay/provider-relay-close-state'
import type { ProviderRelayHost } from '../provider-relay/provider-relay-host'
import { answerProviderRelayRequest } from '../provider-relay/provider-relay-requests'
import { DaemonStreamDataBatcher } from '../transport/stream/daemon-stream-data-batcher'
import { DaemonClientConnections } from './daemon-client-connections'
import type { DaemonServerOptions } from './daemon-server-options'
import { answerDaemonControlRequest } from './daemon-control-request'
import { answerProviderRequest } from './daemon-provider-requests'
import { DaemonServerLifecycle } from './daemon-server-lifecycle'
import { originalDaemonTransportStillConnected } from './daemon-shutdown-requests'

export type DaemonRelayServerOptions = {
  socketPath: string
  tokenPath: string
  pidPath?: string
  launchNonce?: string
  startedAtMs?: number
  publishEndpointOwnership?: () => void
  entryPath?: string
  appVersion?: string
  spawnerExecPath?: string
  providerSpawn?: boolean
  protocolVersion?: number
  onAuthenticatedClientPair?: () => void
  onIdleShutdown?: () => void
  onRpcShutdown?: () => void
  onShutdownRequested?: () => void
  initialAdoptionTestConfig?: DaemonServerOptions['initialAdoptionTestConfig']
  log?: DaemonFileLog
}

/**
 * Pure-TypeScript daemon server hosting only provider relays, bot tool fronts, and provider spawns.
 * Imports zero PTY, node-pty, or headless xterm code so it runs lean on Node or Bun AOT.
 */
export class DaemonRelayServer {
  private static readonly INITIAL_ADOPTION_TIMEOUT_MS = 2 * 60 * 1000

  private readonly log: DaemonFileLog
  private readonly streamDataBatcher: DaemonStreamDataBatcher
  private readonly connections: DaemonClientConnections
  private readonly endpoint: DaemonEndpointLifecycle
  private readonly lifecycle: DaemonServerLifecycle
  private readonly health: DaemonHealthRequests
  private readonly providerWork: Parameters<typeof answerProviderRequest>[3]
  private readonly relays: ProviderRelayHost

  constructor(options: DaemonRelayServerOptions) {
    this.log = options.log ?? createNoopDaemonFileLog()
    const protocolVersion = options.protocolVersion ?? PROTOCOL_VERSION
    const hasIdentity = protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION
    const launchNonce = options.launchNonce ?? (hasIdentity ? randomUUID() : null)
    const startedAtMs =
      options.startedAtMs ?? (hasIdentity ? Date.now() - process.uptime() * 1000 : null)
    const token = randomUUID()

    this.streamDataBatcher = new DaemonStreamDataBatcher(
      (clientId) => this.connections.get(clientId),
      {}
    )

    this.providerWork = {
      providerSpawn: options.providerSpawn === true,
      acceptsProviderWork: () =>
        this.lifecycle.isAcceptingWork() && !this.endpoint.hasLostOwnership()
    }
    const relays = createDaemonProviderRelays({
      ...options,
      protocolVersion,
      daemonInstance: launchNonce,
      acceptsWork: this.providerWork.acceptsProviderWork,
      onLiveCountChanged: () => this.lifecycle.reevaluateIdleShutdown(),
      log: this.log
    })
    this.relays = relays.relays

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
      onTransportChanged: () => this.lifecycle.reevaluateIdleShutdown(),
      onConnectionAccepted: () => this.lifecycle.onConnectionAccepted(),
      onAuthenticatedPair: () => {
        options.onAuthenticatedClientPair?.()
        this.lifecycle.onAuthenticatedPair()
      },
      onLastAuthenticatedClientDisconnected: () =>
        this.lifecycle.onLastAuthenticatedClientDisconnected(),
      onControlRequest: (socket, clientId, request) => {
        this.handleRequest(socket, clientId, request).catch((error: unknown) => {
          this.log.log('client-request-failed', {
            error: error instanceof Error ? error.message : String(error)
          })
        })
      },
      onControlReplaced: (clientId) => this.streamDataBatcher.clear(clientId),
      onClientDisconnected: (clientId) => this.streamDataBatcher.clear(clientId),
      onStreamDisconnected: (clientId) => this.streamDataBatcher.clear(clientId)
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
      onOwnershipLost: () => this.lifecycle.onEndpointOwnershipLost()
    })

    const timers = new Map<number, ReturnType<typeof setTimeout>>()
    let nextTimerId = 1
    this.lifecycle = new DaemonServerLifecycle({
      protocolVersion,
      initialAdoptionTimeoutMs:
        options.initialAdoptionTestConfig?.timeoutMs ??
        DaemonRelayServer.INITIAL_ADOPTION_TIMEOUT_MS,
      clock: options.initialAdoptionTestConfig?.clock ?? {
        setTimeout: (callback: () => void, delayMs: number) => {
          const id = nextTimerId++
          const handle = setTimeout(() => {
            timers.delete(id)
            callback()
          }, delayMs).unref()
          timers.set(id, handle)
          return id
        },
        clearTimeout: (handle: unknown) => {
          if (typeof handle === 'number') {
            const timer = timers.get(handle)
            if (timer) {
              clearTimeout(timer)
              timers.delete(handle)
            }
          }
        },
        now: () => Date.now()
      },
      endpoint: this.endpoint,
      log: this.log,
      isIdle: () => this.isIdle(),
      disposeResources: () => this.disposeResources(),
      onIdleShutdown: options.onIdleShutdown ?? (() => {}),
      onRpcShutdown: options.onRpcShutdown ?? (() => {}),
      onShutdownRequested: options.onShutdownRequested ?? (() => {})
    })

    // Relay-only host owns no PTYs; health preflight treats ptySpawnHealth as trivially healthy.
    this.health = new DaemonHealthRequests(async () => {}, this.log)
  }

  async start(): Promise<void> {
    if (!this.lifecycle.isAcceptingWork()) {
      return
    }
    await this.lifecycle.start((socket) => this.connections.accept(socket))
  }

  shutdown(): Promise<void> {
    return this.lifecycle.shutdown()
  }

  private isIdle(): boolean {
    const noClients = this.connections.transportCount === 0 && this.connections.size === 0
    return (this.endpoint.lost || noClients) && this.relays.idle()
  }

  private async disposeResources(): Promise<void> {
    this.endpoint.stopOwnershipWatch()
    try {
      await this.relays.dispose()
    } catch (error) {
      this.log.log('shutdown-dispose-failed', {
        error: error instanceof Error ? error.message : String(error)
      })
    }
    this.streamDataBatcher.clear()
    await waitForImmediate()
    this.connections.dispose()
  }

  private async handleRequest(
    socket: Socket,
    clientId: string,
    request: DaemonRequest
  ): Promise<void> {
    return answerDaemonControlRequest(
      socket,
      request,
      async () =>
        answerProviderRequest(request, this.connections.get(clientId), socket, this.providerWork) ??
        answerProviderRelayRequest(request, this.connections.get(clientId), socket, this.relays) ??
        this.routeRelayControlRequest(clientId, request, socket),
      () => this.lifecycle.startPendingShutdownReply(clientId, request.id)
    )
  }

  private async routeRelayControlRequest(
    clientId: string,
    request: DaemonRequest,
    sender: Socket
  ): Promise<unknown> {
    if (
      request.type === 'ping' ||
      request.type === 'systemResolverHealth' ||
      request.type === 'fullDiskAccessStatus' ||
      request.type === 'ptySpawnHealth' ||
      request.type === 'asyncIoHealth'
    ) {
      return this.health.handle(request)
    }
    if (request.type === 'listSessions') {
      // Replacement preflight reads missing relay counts as zero and kills the daemon's live relays.
      return {
        sessions: [],
        ...this.relays.sessionCounts()
      }
    }
    if (request.type === 'shutdownIfIdle') {
      const client = this.connections.get(clientId)
      if (client?.controlSocket !== sender) {
        return { retiring: false }
      }
      const stream = client?.streamSocket ?? null
      if (
        request.payload?.stopProviderRelays === true &&
        client &&
        stream &&
        this.connections.size === 1 &&
        this.connections.hasOnlyTransportsFor(client)
      ) {
        await stopProviderRelaysForCompleteQuit(this.relays)
      }
      const retiring =
        client !== undefined &&
        originalDaemonTransportStillConnected(this.connections, client, stream) &&
        this.connections.size === 1 &&
        this.connections.hasOnlyTransportsFor(client) &&
        this.relays.idle()
      if (retiring) {
        this.lifecycle.retireAfterIdleReply(clientId, request.id, client.controlSocket)
      }
      return { retiring }
    }
    if (request.type === 'shutdown') {
      this.log.log('shutdown', {
        reason: 'rpc',
        killSessions: request.payload.killSessions === true
      })
      const serverClose = this.lifecycle.beginOrdinaryShutdownFence()
      if (request.payload.killSessions) {
        await this.relays.dispose().catch((error: unknown) => {
          this.log.log('shutdown-dispose-failed', {
            error: error instanceof Error ? error.message : String(error)
          })
        })
      }
      const controlSocket = this.connections.get(clientId)?.controlSocket
      if (controlSocket) {
        this.lifecycle.deferRpcShutdownUntilReply(clientId, request.id, controlSocket, serverClose)
      } else {
        this.lifecycle.finishRpcShutdownWithoutReply(serverClose)
      }
      return {}
    }
    throw new Error(`Unsupported request on relay-only daemon: ${request.type}`)
  }
}
