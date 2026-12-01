import { unrefTimer } from '../../shared/timers/unref-timer'
import type { WorkerRequestTransport, WorkerThreadFactory } from './worker-thread-transport'

/** Clients own request state and must fail queued calls when spawning fails. */
export class LazyWorkerThreadHost<TResponse> {
  private worker: WorkerRequestTransport | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private cleanupListeners: (() => void) | null = null
  private reportedUnavailable = false
  private lastSpawnFailure: unknown
  private readonly retiring = new Set<{ completion: Promise<void>; failure?: unknown }>()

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
      /** Native calls can delay termination; wait for exit before spawning another worker (#24572). */
      awaitRetirement?: boolean
      /** Workers still exiting that a new spawn may run beside; past it, spawning waits (default 0). */
      retiringSpawnAllowance?: number
      /** Usage ownership fences require exact exit proof after termination fails. */
      strictRetirement?: boolean
    }
  ) {}

  get current(): WorkerRequestTransport | null {
    return this.worker
  }

  get isRetiring(): boolean {
    return this.retiring.size > 0
  }

  /** Workers still exiting forbid a new spawn. */
  get blockedByRetirement(): boolean {
    return this.retiring.size > (this.options.retiringSpawnAllowance ?? 0)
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
    if (this.blockedByRetirement) {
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
    if (!this.options.awaitRetirement) {
      void worker.terminate().catch(() => {})
      return
    }
    const retirement: { completion: Promise<void>; failure?: unknown } = {
      completion: Promise.resolve()
    }
    this.retiring.add(retirement)
    let proveExit!: () => void
    const exitProof = new Promise<void>((resolve) => {
      proveExit = resolve
    })
    const onExit = (): void => {
      worker.off('exit', onExit)
      this.retiring.delete(retirement)
      proveExit()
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
    const pending = [...this.retiring]
    await Promise.all(pending.map((retirement) => retirement.completion))
    const failed = pending.find(
      (retirement) => this.retiring.has(retirement) && retirement.failure !== undefined
    )
    if (failed) {
      throw failed.failure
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
