import { createServer, type Server, type Socket } from 'node:net'
import type { DaemonEndpointLifecycle } from '../endpoint/publication/daemon-endpoint-lifecycle'
import type { DaemonFileLog } from '../observability/daemon-file-log'
import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'

type PendingShutdownReply = { start: () => void }

/** Unref'd wall clock so lifecycle timers never hold the process open. */
export const daemonLifecycleWallClock = {
  setTimeout: (callback: () => void, delayMs: number) => setTimeout(callback, delayMs).unref(),
  clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now()
}

type DaemonServerLifecycleOptions = {
  protocolVersion: number
  initialAdoptionTimeoutMs: number
  clock: {
    setTimeout(callback: () => void, delayMs: number): unknown
    clearTimeout(handle: unknown): void
    now(): number
  }
  endpoint: DaemonEndpointLifecycle
  log: DaemonFileLog
  isIdle: () => boolean
  disposeResources: () => Promise<void>
  onIdleShutdown: () => void
  onRpcShutdown: () => void
  onShutdownRequested: () => void
  onParkWithoutExit?: () => void
}

export class DaemonServerLifecycle {
  private static readonly SHUTDOWN_REPLY_FLUSH_TIMEOUT_MS = 1_000
  private server: Server | null = null
  private state: 'running' | 'idle-shutdown-pending' | 'shutting-down' = 'running'
  private initialAdoptionTimer: unknown = null
  private initialAdoptionDeadlineMs: number | null = null
  private retirementRequested = false
  private rebindInFlight = false
  private shutdownPromise: Promise<void> | null = null
  private ordinaryShutdownServerClose: Promise<void> | null = null
  private readonly pendingShutdownReplies = new Map<string, PendingShutdownReply>()

  constructor(private readonly options: DaemonServerLifecycleOptions) {}

  isAcceptingWork(): boolean {
    return this.state === 'running'
  }

  async start(handleConnection: (socket: Socket) => void): Promise<void> {
    this.server = await this.listenAndPublish(handleConnection)
    if (this.options.protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION) {
      this.armInitialAdoptionTimeout()
    }
    this.options.endpoint.startOwnershipWatch()
  }

  async rebind(
    params: { socketPath: string; tokenPath: string; pidPath?: string },
    handleConnection: (socket: Socket) => void
  ): Promise<void> {
    if (this.options.endpoint.isPublishedAt(params)) {
      return
    }
    if (this.rebindInFlight) {
      throw new Error('Daemon endpoint rebind already in progress')
    }
    this.rebindInFlight = true
    const { cleanupOldArtifacts, restorePrevious } = this.options.endpoint.rebindTarget(params)
    const previousServer = this.server
    try {
      this.server = await this.listenAndPublish(handleConnection)
      this.options.endpoint.startOwnershipWatch()
      cleanupOldArtifacts()
      previousServer?.close()
    } catch (error) {
      restorePrevious()
      throw error
    } finally {
      this.rebindInFlight = false
    }
  }

  private listenAndPublish(handleConnection: (socket: Socket) => void): Promise<Server> {
    return new Promise((resolve, reject) => {
      const server = createServer(handleConnection)
      let settled = false
      let failedError: unknown = null
      let publishing = false
      const settle = (err?: unknown): void => {
        if (!settled) {
          settled = true
          if (err) {
            reject(err)
          } else {
            resolve(server)
          }
        }
      }
      server.on('error', (error: Error) => {
        if (settled) {
          this.options.log.log('server-error', { message: error.message })
          console.warn(`[daemon] Socket server error: ${error.message}`)
          return
        }
        failedError ??= error
        // If publish() is in flight, wait for it to observe isCancelled and exit before rejecting/restoring.
        if (!publishing) {
          settle(error)
        }
      })
      const bindPath = this.options.endpoint.bindPath()
      const failBind = (err: unknown): void => {
        server.close()
        this.options.endpoint.abandonBindPath(bindPath)
        settle(err)
      }
      server.listen(bindPath, () => {
        if (failedError !== null) {
          failBind(failedError)
          return
        }
        this.options.endpoint.secureBindPath(bindPath)
        publishing = true
        this.options.endpoint.publish(bindPath, { isCancelled: () => failedError !== null }).then(
          () => (failedError !== null ? failBind(failedError) : settle()),
          (error: unknown) => failBind(failedError ?? error)
        )
      })
    })
  }

  shutdown(): Promise<void> {
    if (!this.shutdownPromise) {
      const serverClose = this.beginOrdinaryShutdownFence()
      this.shutdownPromise = this.finishOrdinaryShutdown(serverClose)
    }
    return this.shutdownPromise
  }

  onConnectionAccepted(): void {
    this.cancelInitialAdoptionTimer()
  }

  onAuthenticatedPair(): void {
    this.initialAdoptionDeadlineMs = null
    this.cancelInitialAdoptionTimer()
    if (!this.options.endpoint.lost) {
      this.retirementRequested = false
    }
  }

  onLastAuthenticatedClientDisconnected(): void {
    if (this.state === 'running') {
      this.retirementRequested = true
    }
  }

  onEndpointOwnershipLost(): void {
    this.retirementRequested = true
    this.reevaluateIdleShutdown()
  }

  reevaluateIdleShutdown(): void {
    if (this.state !== 'running') {
      return
    }
    if (this.retirementRequested) {
      this.cancelInitialAdoptionTimer()
      if (this.options.isIdle()) {
        this.beginIdleShutdown()
      }
      return
    }
    if (!this.options.isIdle() || this.initialAdoptionDeadlineMs === null) {
      this.cancelInitialAdoptionTimer()
      return
    }
    if (this.initialAdoptionTimer !== null) {
      return
    }
    const remainingMs = Math.max(0, this.initialAdoptionDeadlineMs - this.options.clock.now())
    if (remainingMs === 0) {
      this.initialAdoptionDeadlineMs = null
      this.retirementRequested = true
      this.beginIdleShutdown()
      return
    }
    this.initialAdoptionTimer = this.options.clock.setTimeout(() => {
      this.initialAdoptionTimer = null
      this.initialAdoptionDeadlineMs = null
      this.retirementRequested = true
      this.beginIdleShutdown()
    }, remainingMs)
  }

  beginOrdinaryShutdownFence(): Promise<void> {
    this.options.onShutdownRequested()
    this.state = 'shutting-down'
    this.cancelInitialAdoptionTimer()
    this.ordinaryShutdownServerClose ??= this.beginServerClose()
    return this.ordinaryShutdownServerClose
  }

  unlinkOwnedArtifacts(): void {
    this.options.endpoint.unlinkOwnedArtifacts()
  }

  deferRpcShutdownUntilReply(
    clientId: string,
    requestId: string,
    socket: Socket,
    serverClose: Promise<void>
  ): void {
    const finish = () => this.finishRpcShutdown(serverClose)
    this.deferShutdownUntilReply(clientId, requestId, socket, finish)
  }
  finishRpcShutdownWithoutReply(serverClose: Promise<void>): void {
    this.shutdownPromise ??= this.finishRpcShutdown(serverClose)
  }
  parkAfterFailedJobRelease(serverClose: Promise<void>): void {
    this.shutdownPromise = new Promise<void>(() => {})
    this.options.onParkWithoutExit?.()
    void serverClose.finally(() => this.options.endpoint.unlinkOwnedArtifacts())
    const hold = (): void => void setTimeout(hold, 2_147_483_647)
    hold()
  }
  retireAfterIdleReply(clientId: string, requestId: string, socket: Socket): void {
    this.options.onShutdownRequested()
    this.state = 'shutting-down'
    this.initialAdoptionDeadlineMs = null
    this.retirementRequested = false
    this.cancelInitialAdoptionTimer()
    const serverClose = this.beginServerClose()
    this.deferShutdownUntilReply(clientId, requestId, socket, () =>
      this.finishIdleShutdown(serverClose)
    )
  }

  startPendingShutdownReply(clientId: string, requestId: string): void {
    this.pendingShutdownReplies.get(`${clientId}\u0000${requestId}`)?.start()
  }

  private armInitialAdoptionTimeout(): void {
    this.initialAdoptionDeadlineMs =
      this.options.clock.now() + this.options.initialAdoptionTimeoutMs
    this.reevaluateIdleShutdown()
  }

  private cancelInitialAdoptionTimer(): void {
    if (this.initialAdoptionTimer === null) {
      return
    }
    this.options.clock.clearTimeout(this.initialAdoptionTimer)
    this.initialAdoptionTimer = null
  }

  private beginIdleShutdown(): void {
    this.initialAdoptionTimer = null
    if (this.state !== 'running') {
      return
    }
    this.state = 'idle-shutdown-pending'
    if (!this.options.isIdle()) {
      this.state = 'running'
      this.reevaluateIdleShutdown()
      return
    }
    this.options.onShutdownRequested()
    this.state = 'shutting-down'
    const serverClose = this.beginServerClose()
    this.shutdownPromise = this.finishIdleShutdown(serverClose)
  }

  private async finishOrdinaryShutdown(serverClose: Promise<void>): Promise<void> {
    this.options.endpoint.unlinkOwnedArtifacts()
    await this.disposeResources()
    await serverClose
  }

  private async finishRpcShutdown(serverClose: Promise<void>): Promise<void> {
    await this.finishOrdinaryShutdown(serverClose)
    this.options.onRpcShutdown()
  }

  private async finishIdleShutdown(serverClose: Promise<void>): Promise<void> {
    await this.finishOrdinaryShutdown(serverClose)
    this.options.onIdleShutdown()
  }

  private async disposeResources(): Promise<void> {
    await this.options.disposeResources()
    this.pendingShutdownReplies.clear()
  }

  private beginServerClose(): Promise<void> {
    const server = this.server
    this.server = null
    if (!server) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => server.close(() => resolve()))
  }

  private deferShutdownUntilReply(
    clientId: string,
    requestId: string,
    socket: Socket,
    finish: () => Promise<void>
  ): void {
    const key = `${clientId}\u0000${requestId}`
    let started = false
    let timer: ReturnType<typeof setTimeout>
    const start = (): void => {
      if (started) {
        return
      }
      started = true
      clearTimeout(timer)
      socket.off('close', start)
      socket.off('error', start)
      this.pendingShutdownReplies.delete(key)
      this.shutdownPromise ??= finish()
    }
    timer = setTimeout(start, DaemonServerLifecycle.SHUTDOWN_REPLY_FLUSH_TIMEOUT_MS)
    timer.unref()
    socket.once('close', start)
    socket.once('error', start)
    this.pendingShutdownReplies.set(key, { start })
  }
}
