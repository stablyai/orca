import { assertWslNotLatchedAbsent } from '@orca/process-host/wsl-not-installed-latch'
import { monotonicNow } from '#shared/concurrency/deadline-settle-notifier'
import { errorMessage } from '#shared/errors/error-message'
import { LazyWorkerThreadHost } from '../worker-threads/lazy-worker-thread-host'
import type { WorkerThreadFactory } from '../worker-threads/worker-thread-transport'
import { createChildProcessHost, isHelper, replaceWhenStalled } from './child-process-helper'
import { postProviderOwnerRequest } from './worker-thread-provider-owner-request'
import type {
  DiscoveryQuery,
  DiscoveryResult,
  WorkerThreadServerEvent,
  WorkerThreadChildRequest,
  WorkerThreadChildSpec,
  WorkerThreadProviderOwnerSpec
} from './worker-thread-child-process-protocol'
import {
  isWorkerChildStdinWriteError,
  toWorkerChildError,
  WorkerThreadChildProcess
} from './worker-thread-child-stdin'

export { isWorkerChildStdinWriteError, WorkerThreadChildProcess }

// #27362: Windows code-integrity hashing can block CreateProcessW for seconds on the calling loop. Spawn in a worker and fail closed if unavailable (#11161).

// Amortize worker startup across nearby probes without holding an idle isolate for minutes.
export const IDLE_TEARDOWN_MS = 45_000
const MAX_START_RETRY_DELAY_MS = 5 * 60_000

/** Error code for a child whose worker died: its pipes closed with the worker, but no close event will arrive. */
export const WORKER_CHILD_ABANDONED_CODE = 'ERR_ORCA_WORKER_CHILD_ABANDONED'

export function isAbandonedWorkerChildError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error
    ? error.code === WORKER_CHILD_ABANDONED_CODE
    : false
}

/** The worker died or could not take the launch; says nothing about the program itself. */
export function isWorkerLossError(error: unknown): boolean {
  return (
    isAbandonedWorkerChildError(error) ||
    (error instanceof Error && 'code' in error && error.code === 'ERR_ORCA_WORKER_UNAVAILABLE')
  )
}

export class WorkerThreadChildProcessHost {
  private readonly host: LazyWorkerThreadHost<WorkerThreadServerEvent>
  private readonly children = new Map<number, WorkerThreadChildProcess>()
  private readonly providerOwners = new Map<
    number,
    { resolve: (result: { pid: number }) => void; reject: (error: Error) => void }
  >()
  // Detached provider owners whose uv_process_t lives on this worker; keep the worker alive until they exit so they are reaped.
  private readonly liveProviderOwners = new Set<number>()
  private readonly discoveries = new Map<number, (result?: DiscoveryResult) => void>()
  private nextId = 1
  private workerAnswered = false
  private workerError: string | null = null
  // Consecutive workers that died before answering; one may be transient, an unloadable chunk is not, so back off.
  private startFailures = 0
  private retryStartAt = 0
  // Settles true on the current worker's 'ready', false if it exits first.
  private ready: { promise: Promise<boolean>; settle: (ready: boolean) => void } | null = null

  constructor(factory: WorkerThreadFactory = createChildProcessHost) {
    this.host = new LazyWorkerThreadHost<WorkerThreadServerEvent>({
      factory,
      idleTeardownMs: IDLE_TEARDOWN_MS,
      onMessage: (event) => this.route(event),
      // A worker error can arrive ahead of messages it already posted; its exit comes after them, so decide there.
      onError: (error) => {
        this.workerError ??= error.message
      },
      onExit: (code) =>
        this.abandonAll(
          this.workerError === null
            ? `Child process worker exited with code ${code}`
            : `Child process worker failed: ${this.workerError}`
        ),
      // Replacing a retired helper would fork this process at its current size.
      isIdle: () => this.idle() && (!isHelper(this.host.current) || this.stalled),
      onUnavailable: (error) =>
        console.warn(`[worker-thread-child-process] worker unavailable. ${errorMessage(error)}`)
    })
  }

  /** A launch is blocking this host's helper; what it already runs stays with it. */
  get stalled(): boolean {
    return isHelper(this.host.current) && this.host.current.stalled
  }

  /** Starts or reuses the worker; false while it cannot run. After a failed start, false until a replacement answers. */
  available(): boolean {
    return this.ensureWorker() && (this.startFailures === 0 || this.workerAnswered)
  }

  /** True once the worker has loaded its entry; false if it can't start or dies first. */
  whenReady(): Promise<boolean> {
    return this.ensureWorker() && this.ready ? this.ready.promise : Promise.resolve(false)
  }

  /** Starts a cold worker without waiting; its first message is 'ready', so having answered means loaded. */
  isReady(): boolean {
    return this.ensureWorker() && this.workerAnswered
  }

  private ensureWorker(): boolean {
    if (!this.host.current) {
      if (monotonicNow() < this.retryStartAt) {
        return false
      }
      // A fresh worker (first use or after idle teardown) has not proven it starts yet.
      this.workerAnswered = false
      this.workerError = null
      this.ready?.settle(false)
      const ready = Promise.withResolvers<boolean>()
      this.ready = { promise: ready.promise, settle: ready.resolve }
    }
    return this.host.ensure() !== null
  }

  spawn(spec: WorkerThreadChildSpec): WorkerThreadChildProcess {
    const id = this.nextId++
    const child = new WorkerThreadChildProcess(id, (request) => this.post(request))
    if (this.ensureWorker()) {
      this.host.clearIdleTimer()
      this.children.set(id, child)
      if (this.post({ type: 'spawn', id, spec })) {
        return child
      }
      this.forget(id)
    }
    // Deferred like Node's own spawn errors, so the caller can attach listeners first.
    process.nextTick(() =>
      child.receive({
        type: 'spawn-error',
        id,
        error: {
          message: 'Child process worker is unavailable',
          code: 'ERR_ORCA_WORKER_UNAVAILABLE'
        }
      })
    )
    return child
  }

  spawnProviderOwner(
    spec: WorkerThreadProviderOwnerSpec,
    signal?: AbortSignal
  ): Promise<{ pid: number }> {
    const id = this.nextId++
    if (!this.ensureWorker()) {
      return Promise.reject(new Error('Child process worker is unavailable'))
    }
    this.host.clearIdleTimer()
    return postProviderOwnerRequest(
      id,
      spec,
      signal,
      () => this.host.current,
      (resolve, reject, cleanup) =>
        this.providerOwners.set(id, {
          resolve: (value) => (cleanup(), resolve(value)),
          reject: (error) => (cleanup(), reject(error))
        }),
      () => {
        this.providerOwners.delete(id)
        this.scheduleIdleIfEmpty()
      }
    )
  }

  discover(query: DiscoveryQuery, signal?: AbortSignal): Promise<DiscoveryResult> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      if (workerDisabled() || signal?.aborted || !this.ensureWorker()) {
        throw new Error('Discovery worker unavailable')
      }
      this.host.clearIdleTimer()
      const finish = (result?: DiscoveryResult): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        this.discoveries.delete(id)
        this.scheduleIdleIfEmpty()
        if (result) {
          resolve(result)
        } else {
          reject(new Error('Windows discovery failed'))
        }
      }
      const cancel = (): void => {
        this.post({ type: 'cancel-discover', id })
        finish()
      }
      signal?.addEventListener('abort', cancel)
      const timer = setTimeout(cancel, 10_000)
      timer.unref?.()
      this.discoveries.set(id, finish)
      if (!this.post({ type: 'discover', id, query, deadlineAt: Date.now() + 10000 })) {
        finish()
      }
    })
  }

  private idle(): boolean {
    const { children, discoveries, providerOwners, liveProviderOwners } = this
    return !(children.size || discoveries.size || providerOwners.size || liveProviderOwners.size)
  }

  private scheduleIdleIfEmpty(): void {
    if (this.idle()) {
      this.host.scheduleIdleTeardown()
    }
  }

  private post(request: WorkerThreadChildRequest): boolean {
    const worker = this.host.current
    const { id } = request
    if (!worker || (!this.discoveries.has(id) && !this.children.has(id))) {
      return false
    }
    try {
      worker.postMessage(request)
      return true
    } catch {
      return false
    }
  }

  private route(event: WorkerThreadServerEvent): void {
    this.workerAnswered = true
    this.startFailures = 0
    if (event.type === 'discovered') {
      this.discoveries.get(event.id)?.(event.result)
      return
    }
    if (event.type === 'ready') {
      this.ready?.settle(true)
      // Every launch that started this worker may have been cancelled while it loaded.
      this.scheduleIdleIfEmpty()
      return
    }
    if (event.type === 'provider-owner-exit') {
      this.liveProviderOwners.delete(event.id)
      this.scheduleIdleIfEmpty()
      return
    }
    if (event.type === 'provider-owner-spawned' || event.type === 'provider-owner-error') {
      const pending = this.providerOwners.get(event.id)
      this.providerOwners.delete(event.id)
      if (event.type === 'provider-owner-spawned') {
        this.liveProviderOwners.add(event.id)
      }
      this.scheduleIdleIfEmpty()
      if (pending) {
        if (event.type === 'provider-owner-spawned') {
          pending.resolve({ pid: event.pid })
        } else {
          pending.reject(toWorkerChildError(event.error))
        }
      }
      return
    }
    const child = this.children.get(event.id)
    if (!child) {
      return
    }
    child.receive(event)
    if (event.type === 'close' && event.retained) {
      this.post({ type: 'release', id: event.id })
    }
    if (
      event.type === 'spawn-error' ||
      (child.closed &&
        (!child.ownedGroupStopping || child.ownedGroupTerminated || child.ownedGroupStopUnverified))
    ) {
      this.forget(event.id)
    }
  }

  private forget(id: number): void {
    this.children.delete(id)
    this.scheduleIdleIfEmpty()
  }

  // Worker death closes stdin for graceful stop but proves no child exit; omit close so drain windows/home locks still expire normally.
  private abandonAll(message: string): void {
    this.ready?.settle(false)
    if (!this.workerAnswered) {
      if (this.startFailures === 0) {
        console.warn(`[worker-thread-child-process] worker died before answering. ${message}`)
      }
      // The first retry is immediate; repeated failures wait 1 s, 3 s, 7 s and so on.
      this.retryStartAt =
        monotonicNow() + Math.min((2 ** this.startFailures - 1) * 1_000, MAX_START_RETRY_DELAY_MS)
      this.startFailures++
    }
    this.workerAnswered = false
    this.workerError = null
    const abandoned = [...this.children.values()]
    this.children.clear()
    const abandonedOwners = [...this.providerOwners.values()]
    this.providerOwners.clear()
    this.liveProviderOwners.clear()
    this.host.destroy()
    for (const finish of this.discoveries.values()) {
      finish()
    }
    for (const owner of abandonedOwners) {
      owner.reject(Object.assign(new Error(message), { code: WORKER_CHILD_ABANDONED_CODE }))
    }
    // The worker posts a pid in the turn it creates the process and its messages arrive before 'exit',
    // so a child without one was never created (queued, or the worker was not ready): it fails to start.
    for (const child of abandoned) {
      child.receive({
        type: child.pid === undefined ? 'spawn-error' : 'error',
        id: child.id,
        error: { message, code: WORKER_CHILD_ABANDONED_CODE }
      })
    }
  }
}

const shared = replaceWhenStalled(() => new WorkerThreadChildProcessHost())
export const workerDisabled = (): boolean => process.env.ORCA_CHILD_PROCESS_WORKER_DISABLED === '1'

export function spawnProcessOnWorkerThread(
  spec: WorkerThreadChildSpec,
  host?: WorkerThreadChildProcessHost
): WorkerThreadChildProcess {
  // The worker has its own module state, so only main knows WSL was proven absent.
  assertWslNotLatchedAbsent(spec.program)
  return (host ?? shared()).spawn(spec)
}

/** Resolves true once a spawn would reach a worker that loaded its entry; false means spawn locally. */
export function whenSpawnWorkerReady(host?: WorkerThreadChildProcessHost): Promise<boolean> {
  return workerDisabled() ? Promise.resolve(false) : (host ?? shared()).whenReady()
}

/** Never waits: false while the worker boots (the boot starts), so the caller spawns locally meanwhile. */
export function spawnWorkerReadyNow(host?: WorkerThreadChildProcessHost): boolean {
  return !workerDisabled() && (host ?? shared()).isReady()
}

export function spawnProviderOwnerOnWorkerThread(
  spec: WorkerThreadProviderOwnerSpec,
  signal?: AbortSignal
): Promise<{ pid: number }> {
  return shared().spawnProviderOwner(spec, signal)
}

/** True when a spawn now would reach a live worker; callers that must not fail can spawn locally instead. */
export function canSpawnOnWorkerThread(): boolean {
  return shared().available()
}

export const queryWindowsDiscovery = (
  query: DiscoveryQuery,
  signal?: AbortSignal
): Promise<DiscoveryResult> => shared().discover(query, signal)
