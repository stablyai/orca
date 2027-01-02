import { unrefTimer } from '#shared/timers/unref-timer'
import { UTILITY_WORKER_HOST_PAUSED } from '../utility-worker-host/utility-worker-host-protocol'
import type {
  WorkerGracefulClose,
  WorkerRequestTransport,
  WorkerThreadFactory
} from './worker-thread-transport'

const RETIREMENT_WAIT_MS = 2_000

type WorkerRetirement = { completion: Promise<void>; failure?: unknown }

function ignoreRetiredWorkerError(): void {}

/** Clients own request state and must fail queued calls when spawning fails. */
export class LazyWorkerThreadHost<TResponse> {
  private worker: WorkerRequestTransport | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private retirementWait = false
  private cleanupListeners: (() => void) | null = null
  private reportedUnavailable = false
  private lastSpawnFailure: unknown
  private workerExited = false
  private retiring: WorkerRetirement | null = null

  constructor(
    private readonly options: {
      name?: string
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
      /** Usage ownership fences require exact exit proof after termination fails. */
      strictRetirement?: boolean
      /** Ask the worker to close cleanly before falling back to terminate(). */
      gracefulClose?: WorkerGracefulClose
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
      const onExit = (code: number): void => {
        if (this.worker === worker) {
          this.workerExited = true
        }
        this.options.onExit(code)
      }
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
      this.workerExited = false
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
    const alreadyExited = this.workerExited
    this.workerExited = false
    if (!worker) {
      return
    }
    this.cleanupListeners?.()
    this.cleanupListeners = null
    worker.removeAllListeners()
    // A queued worker error can arrive after the owner detaches during termination.
    worker.on('error', ignoreRetiredWorkerError)
    if (alreadyExited) {
      return
    }
    const gracefulClose = this.options.gracefulClose
    if (!this.options.awaitRetirement && !gracefulClose) {
      void worker.terminate().catch(() => {
        // Ignore termination failures on detached workers.
      })
      return
    }
    this.retireWorker(worker, gracefulClose)
  }

  private retireWorker(
    worker: WorkerRequestTransport,
    gracefulClose: WorkerGracefulClose | undefined
  ): void {
    const retirement: WorkerRetirement | null = this.options.awaitRetirement
      ? { completion: Promise.resolve() }
      : null
    if (retirement) {
      this.retiring = retirement
    }
    let proveExit!: () => void
    const exitProof = new Promise<void>((resolve) => {
      proveExit = resolve
    })
    let settled = false
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null
    const clearFallbackTimer = (): void => {
      if (fallbackTimer) {
        clearTimeout(fallbackTimer)
        fallbackTimer = null
      }
    }
    const finish = (): void => {
      if (settled) {
        return
      }
      settled = true
      clearFallbackTimer()
      worker.off('exit', finish)
      if (retirement && this.retiring === retirement) {
        this.retiring = null
      }
      proveExit()
    }
    const forceTerminate = (): Promise<void> =>
      worker.terminate().then(finish, (error: unknown) => {
        if (settled) {
          return
        }
        if (retirement && this.options.strictRetirement) {
          clearFallbackTimer()
          // Keep the exit listener registered so a late exit clears this.retiring and unblocks callers.
          retirement.failure = error
          proveExit()
        } else {
          finish()
        }
      })
    worker.on('exit', finish)
    if (!gracefulClose) {
      const terminated = forceTerminate()
      if (retirement) {
        retirement.completion = Promise.race([exitProof, terminated])
      }
      return
    }
    let fallbackPromise: Promise<void> | null = null
    try {
      gracefulClose.requestClose(worker)
    } catch {
      fallbackPromise = forceTerminate()
    }
    if (!fallbackPromise && !settled) {
      fallbackTimer = setTimeout(() => {
        fallbackTimer = null
        if (!settled) {
          void forceTerminate()
        }
      }, gracefulClose.timeoutMs)
      unrefTimer(fallbackTimer)
    }
    if (retirement) {
      retirement.completion = fallbackPromise
        ? Promise.race([exitProof, fallbackPromise])
        : exitProof
    }
  }

  async retired(): Promise<void> {
    const retirement = this.retiring
    await retirement?.completion
    if (this.retiring === retirement && retirement?.failure !== undefined) {
      throw retirement.failure
    }
  }

  waitForRetirement(onReady: () => void, onUnavailable: () => void): void {
    if (this.retirementWait) {
      return
    }
    this.retirementWait = true
    let settled = false
    const settle = (canResume: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      this.retirementWait = false
      return (canResume ? onReady : onUnavailable)()
    }
    const waitMs = RETIREMENT_WAIT_MS + (this.options.gracefulClose?.timeoutMs ?? 0)
    const timer = setTimeout(() => settle(false), waitMs)
    unrefTimer(timer)
    void this.retired().then(
      () => settle(!this.isRetiring),
      () => settle(false)
    )
  }

  warnUnavailable(queueLength: number): string {
    if (this.isRetiring) {
      const reason = 'previous worker still exiting'
      console.warn(
        `[worker-threads] ${this.options.name ?? 'worker-thread'} unavailable (${reason}); failing ${queueLength} queued call(s)`
      )
      return reason
    }
    const failure = this.lastSpawnFailure
    return failure instanceof Error &&
      'code' in failure &&
      failure.code === UTILITY_WORKER_HOST_PAUSED
      ? failure.message
      : 'worker spawn failed'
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
