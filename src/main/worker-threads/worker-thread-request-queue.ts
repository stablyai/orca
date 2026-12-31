import { LazyWorkerThreadHost } from './lazy-worker-thread-host'
import { activeWorkerWaitReader } from './worker-thread-transport'
import type {
  WorkerQueueOwnerFailures as OwnerFailures,
  WorkerQueuePendingCall as PendingCall,
  WorkerThreadRequestOwner,
  WorkerThreadRequestQueueOptions
} from './worker-thread-transport'

export type { WorkerThreadRequestOwner }

/** Serialize worker calls; failures must never move their work onto the main thread. */

export class WorkerThreadRequestQueue<
  TRequest extends { id: number },
  TResponse extends { id: number }
> {
  private active: PendingCall<TRequest, TResponse> | null = null
  private readonly queue = new Map<number, PendingCall<TRequest, TResponse>>()
  private consecutiveDeaths = 0
  private readonly ownerFailures = new WeakMap<WorkerThreadRequestOwner, OwnerFailures>()
  private nextId = 1
  private disposed = false
  private readonly host: LazyWorkerThreadHost<TResponse>

  constructor(private readonly options: WorkerThreadRequestQueueOptions<TRequest>) {
    this.host = new LazyWorkerThreadHost<TResponse>({
      name: options.name,
      factory: options.factory,
      idleTeardownMs: options.idleTeardownMs,
      onMessage: (response) => this.onMessage(response),
      onError: (error) => this.onWorkerFault(error),
      onExit: (code) => this.onWorkerExit(code),
      isIdle: () => !this.active && this.queue.size === 0,
      onUnavailable: options.onUnavailable,
      awaitRetirement: options.awaitRetirement
    })
  }

  /** The timeout starts at dispatch, excluding time queued behind other requests. */
  dispatch(
    buildRequest: (id: number) => TRequest,
    timeoutMs: number,
    signal?: AbortSignal,
    owner?: WorkerThreadRequestOwner,
    abortWhileQueuedOnly = false,
    onlyExistingWorker = false
  ): Promise<TResponse> {
    return new Promise((resolve, reject) => {
      if (this.disposed) {
        reject(new Error('Worker request queue disposed'))
        return
      }
      if (signal?.aborted) {
        reject(signal.reason ?? new Error('Worker request aborted'))
        return
      }
      const targetWorker = onlyExistingWorker ? this.host.current : undefined
      if (onlyExistingWorker && (!targetWorker || this.host.isRetiring)) {
        reject(new Error('Worker is not running'))
        return
      }
      const refused = owner && this.ownerFailures.get(owner)?.refused
      if (refused) {
        reject(refused)
        return
      }
      // Build before checking capacity so a rejection can identify the dropped work.
      const callId = this.nextId++
      const request = buildRequest(callId)
      const cap = this.options.queueCap
      if (cap && this.queue.size >= cap.maxQueuedCalls) {
        reject(new Error(cap.describeFull(request)))
        return
      }
      // A new unowned burst must not inherit the previous burst's crash count.
      if (!owner && !this.active && this.queue.size === 0) {
        this.consecutiveDeaths = 0
      }
      const onWorkerWait = this.isBusy ? activeWorkerWaitReader.current?.() : undefined
      const call: PendingCall<TRequest, TResponse> = {
        request,
        timeoutMs,
        deadlineAt: this.options.deadlineIncludesQueue ? Date.now() + timeoutMs : undefined,
        resolve,
        reject,
        timer: null,
        signal,
        owner,
        abortWhileQueuedOnly,
        targetWorker: targetWorker ?? undefined,
        cleanupAbort: () => signal?.removeEventListener('abort', abort),
        ...(onWorkerWait ? { queuedAt: performance.now(), onWorkerWait } : {})
      }
      const abort = (): void => {
        if (this.active === call && abortWhileQueuedOnly) {
          return
        }
        if (this.active === call) {
          this.host.destroy()
        } else if (!this.queue.delete(callId)) {
          return
        }
        this.settle(call, () => reject(signal?.reason ?? new Error('Worker request aborted')))
        this.afterSettle()
      }
      signal?.addEventListener('abort', abort, { once: true })
      if (call.deadlineAt !== undefined) {
        call.timer = setTimeout(() => {
          if (this.active === call || !this.queue.delete(callId)) {
            return
          }
          this.settle(call, () => reject(new Error(this.options.describeTimeout(call.timeoutMs))))
          this.afterSettle()
        }, timeoutMs)
        call.timer.unref?.()
      }
      this.queue.set(callId, call)
      this.pump()
    })
  }

  dispose(): void {
    this.disposed = true
    this.host.destroy()
    const pending = this.active ? [this.active, ...this.queue.values()] : [...this.queue.values()]
    this.queue.clear()
    for (const call of pending) {
      this.settle(call, () => call.reject(new Error('Worker request queue disposed')))
    }
  }

  retired(): Promise<void> {
    return this.host.retired()
  }

  /** A terminated worker that has not exited yet; nothing new can start until it does. */
  get isRetiring(): boolean {
    return this.host.isRetiring
  }

  get isWarm(): boolean {
    return this.host.current !== null
  }

  /** True when a request is currently running or queued on this worker. */
  get isBusy(): boolean {
    return this.active !== null || this.queue.size > 0
  }

  isActive(signal: AbortSignal): boolean {
    return this.active?.signal === signal
  }

  private peekHead(): [number, PendingCall<TRequest, TResponse>] | undefined {
    return this.queue.entries().next().value
  }

  private pump(): void {
    if (this.disposed || this.active || this.queue.size === 0) {
      return
    }
    // A shared signal is already aborted before its remaining listeners run.
    let entry = this.peekHead()
    while (entry) {
      const [callId, head] = entry
      if (head.signal?.aborted || this.options.stillWanted?.(head.request) === false) {
        this.queue.delete(callId)
        this.settle(head, () =>
          head.reject(head.signal?.reason ?? new Error('Worker request aborted'))
        )
        entry = this.peekHead()
        continue
      }
      if (head.deadlineAt !== undefined && head.deadlineAt <= Date.now()) {
        this.queue.delete(callId)
        this.settle(head, () =>
          head.reject(new Error(this.options.describeTimeout(head.timeoutMs)))
        )
        entry = this.peekHead()
        continue
      }
      if (head.targetWorker && this.host.current !== head.targetWorker) {
        this.queue.delete(callId)
        this.settle(head, () => head.reject(new Error('Worker is not running')))
        entry = this.peekHead()
        continue
      }
      break
    }
    if (!entry) {
      this.host.scheduleIdleTeardown()
      return
    }
    const [nextId, nextCall] = entry
    const worker = nextCall.targetWorker ?? this.host.ensure()
    if (!worker) {
      if (this.host.isRetiring) {
        this.host.waitForRetirement(
          () => this.pump(),
          () => this.failQueuedAsUnavailable()
        )
        return
      }
      this.failQueuedAsUnavailable()
      return
    }
    if (!this.queue.delete(nextId)) {
      return
    }
    this.noteQueuedWait(nextCall)
    this.active = nextCall
    this.host.clearIdleTimer()
    this.armDeadline(nextCall)
    try {
      const transfer = this.options.getTransferList?.(nextCall.request)
      if (transfer && transfer.length > 0) {
        worker.postMessage(nextCall.request, transfer)
      } else {
        worker.postMessage(nextCall.request)
      }
    } catch (error) {
      this.onWorkerFault(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private armDeadline(call: PendingCall<TRequest, TResponse>): void {
    if (call.timer) {
      clearTimeout(call.timer)
    }
    const delayMs =
      call.deadlineAt !== undefined ? Math.max(1, call.deadlineAt - Date.now()) : call.timeoutMs
    call.timer = setTimeout(() => this.onTimeout(call), delayMs)
    call.timer.unref?.()
  }

  private onMessage(response: TResponse): void {
    const call = this.active
    if (!call || call.request.id !== response.id) {
      return
    }
    if (this.options.isProgress?.(response)) {
      if (call.deadlineAt === undefined) {
        this.armDeadline(call)
      } else if (call.deadlineAt <= Date.now()) {
        this.onTimeout(call)
      }
      return
    }
    if (call.owner) {
      this.failuresFor(call.owner).consecutiveDeaths = 0
    } else {
      this.consecutiveDeaths = 0
    }
    this.settle(call, () => call.resolve(response))
    this.afterSettle()
  }

  private onTimeout(call: PendingCall<TRequest, TResponse>): void {
    if (this.active !== call) {
      return
    }
    this.onWorkerFault(new Error(this.options.describeTimeout(call.timeoutMs)))
  }

  private onWorkerExit(code: number): void {
    // Drop cleanly exited handles so the next call cannot post to a dead worker.
    if (code === 0 && !this.active && this.queue.size === 0) {
      this.host.destroy()
      return
    }
    this.onWorkerFault(new Error(this.options.describeExit(code)))
  }

  private onWorkerFault(error: Error): void {
    const failed = this.active
    this.host.destroy()
    if (!failed) {
      this.pump()
      return
    }
    const deaths = failed.owner
      ? ++this.failuresFor(failed.owner).consecutiveDeaths
      : ++this.consecutiveDeaths
    this.settle(failed, () => failed.reject(error))
    if (deaths >= this.options.maxConsecutiveDeaths) {
      this.drainQueueAfterCrashLoop(error, failed.owner)
      return
    }
    if (this.queue.size > 0) {
      this.pump()
    }
  }

  private drainQueueAfterCrashLoop(error: Error, owner?: WorkerThreadRequestOwner): void {
    const pending: PendingCall<TRequest, TResponse>[] = []
    for (const [callId, call] of this.queue) {
      if (call.owner === owner) {
        this.queue.delete(callId)
        pending.push(call)
      }
    }
    const drainError = new Error(this.options.describeCrashLoop(error.message))
    if (owner) {
      this.failuresFor(owner).refused = drainError
    } else {
      this.consecutiveDeaths = 0
    }
    for (const call of pending) {
      this.settle(call, () => call.reject(drainError))
    }
    this.afterSettle()
  }

  private failuresFor(owner: WorkerThreadRequestOwner): OwnerFailures {
    let failures = this.ownerFailures.get(owner)
    if (!failures) {
      failures = { consecutiveDeaths: 0, refused: null }
      this.ownerFailures.set(owner, failures)
    }
    return failures
  }

  private failQueuedAsUnavailable(): void {
    const pending = [...this.queue.values()]
    this.queue.clear()
    if (pending.length === 0) {
      return
    }
    const reason = this.host.warnUnavailable(pending.length)
    for (const call of pending) {
      this.settle(call, () => call.reject(this.options.createUnavailableError(reason)))
    }
  }

  private noteQueuedWait(call: PendingCall<TRequest, TResponse>): void {
    if (call.queuedAt !== undefined) {
      call.onWorkerWait?.(Math.max(0, performance.now() - call.queuedAt))
      call.queuedAt = undefined
    }
  }

  private settle(call: PendingCall<TRequest, TResponse>, run: () => void): void {
    this.noteQueuedWait(call)
    call.cleanupAbort()
    if (call.timer) {
      clearTimeout(call.timer)
      call.timer = null
    }
    if (this.active === call) {
      this.active = null
    }
    run()
  }

  private afterSettle(): void {
    if (this.queue.size > 0) {
      this.pump()
    } else {
      this.host.scheduleIdleTeardown()
    }
  }
}
