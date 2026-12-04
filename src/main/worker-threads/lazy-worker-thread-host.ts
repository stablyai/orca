import { unrefTimer } from '../../shared/timers/unref-timer'
import type { WorkerRequestTransport, WorkerThreadFactory } from './worker-thread-transport'

/** Clients own request state and must fail queued calls when spawning fails. */
export class LazyWorkerThreadHost<TResponse> {
  private worker: WorkerRequestTransport | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private cleanupListeners: (() => void) | null = null
  private reportedUnavailable = false
  private lastSpawnFailure: unknown
  private retiring: { completion: Promise<void>; failure?: unknown } | null = null

  constructor(
    private readonly options: {
      factory: WorkerThreadFactory
      idleTeardownMs: number
      onMessage: (response: TResponse) => void
      onError: (error: Error) => void
      onExit: (code: number) => void
      /** No active or queued requests; checked again at idle expiry. */
      isIdle: () => boolean
      /** Called only for the first spawn failure. */
      onUnavailable: (error: unknown) => void
      /** Called whenever an active worker is torn down (idle retirement, fault, exit, or dispose). */
      onDestroy?: () => void
      /** Native calls can delay termination; wait for exit before spawning another worker (#24572). */
      awaitRetirement?: boolean
      /** Bounded fallback so a missed exit event cannot wedge retirement indefinitely. */
      retirementTimeoutMs?: number
      /** Usage ownership fences require exact exit proof after termination fails. */
      strictRetirement?: boolean
    }
  ) {}

  get current(): WorkerRequestTransport | null {
    return this.worker
  }

  get isRetiring(): boolean {
    return this.retiring !== null
  }

  /** Why the last spawn failed, so callers can tell the user (e.g. a paused worker host). */
  get spawnFailure(): unknown {
    return this.lastSpawnFailure
  }

  /** Returns null if spawning fails or a previous worker is still retiring. */
  ensure(): WorkerRequestTransport | null {
    if (this.worker) {
      return this.worker
    }
    if (this.retiring) {
      return null
    }
    try {
      const worker = this.options.factory()
      const onMessage = (response: TResponse): void => this.options.onMessage(response)
      const onError = (error: Error): void => this.options.onError(error)
      const onExit = (code: number): void => this.options.onExit(code)
      worker.on('message', onMessage)
      worker.on('error', onError)
      worker.on('exit', onExit)
      this.cleanupListeners = () => {
        worker.off('message', onMessage)
        worker.off('error', onError)
        worker.off('exit', onExit)
      }
      // Never keep the app alive for background work.
      worker.unref?.()
      this.worker = worker
      this.lastSpawnFailure = undefined
      return worker
    } catch (err) {
      this.lastSpawnFailure = err
      if (!this.reportedUnavailable) {
        this.reportedUnavailable = true
        this.options.onUnavailable(err)
      }
      return null
    }
  }

  destroy(): void {
    this.clearIdleTimer()
    const worker = this.worker
    this.worker = null
    if (!worker) {
      return
    }
    this.cleanupListeners?.()
    this.cleanupListeners = null
    worker.removeAllListeners()
    this.options.onDestroy?.()
    if (!this.options.awaitRetirement) {
      void worker.terminate().catch(() => {})
      return
    }
    const retirement: { completion: Promise<void>; failure?: unknown } = {
      completion: Promise.resolve()
    }
    this.retiring = retirement
    let proveExit!: () => void
    const exitProof = new Promise<void>((resolve) => {
      proveExit = resolve
    })
    const onExit = (): void => {
      if (retirementTimer) {
        clearTimeout(retirementTimer)
        retirementTimer = null
      }
      worker.off('exit', onExit)
      if (this.retiring === retirement) {
        this.retiring = null
      }
      proveExit()
    }
    let retirementTimer: ReturnType<typeof setTimeout> | null = null
    if (this.options.retirementTimeoutMs && !this.options.strictRetirement) {
      retirementTimer = setTimeout(onExit, this.options.retirementTimeoutMs)
      unrefTimer(retirementTimer)
    }
    worker.on('exit', onExit)
    const terminated = worker.terminate().then(onExit, (error: unknown) => {
      if (this.options.strictRetirement) {
        retirement.failure = error
      } else {
        onExit()
      }
    })
    retirement.completion = Promise.race([exitProof, terminated])
  }

  async retired(): Promise<void> {
    const retirement = this.retiring
    await retirement?.completion
    if (this.retiring === retirement && retirement?.failure !== undefined) {
      throw retirement.failure
    }
  }

  scheduleIdleTeardown(): void {
    this.clearIdleTimer()
    if (!this.worker) {
      return
    }
    const timer = setTimeout(() => {
      this.idleTimer = null
      // Recheck idle state so requests arriving during the delay survive.
      if (this.options.isIdle()) {
        this.destroy()
      }
    }, this.options.idleTeardownMs)
    unrefTimer(timer)
    this.idleTimer = timer
  }

  clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }
}
