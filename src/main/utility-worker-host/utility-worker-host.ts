import type { BackendHeavyWorkerEndReason } from '#shared/backend/backend-runtime-contract'
import type { Worker } from 'node:worker_threads'
import { app, MessageChannelMain, type MessagePortMain } from 'electron'
import type { CrashReportBreadcrumbData } from '#shared/crash-reporting/crash-reporting'
import { RuntimeIpcLaunchError } from '../backend-desktop/runtime-ipc-host'
import { recordDurableCrashBreadcrumb } from '../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import type { SlowProcessStartProgram } from '../telemetry/slow-process-start-telemetry'
import {
  UtilityWorkerHostCrashLoop,
  type UtilityWorkerHostCrashCap
} from './utility-worker-host-crash-loop'
import { HostedWorker, isResourceStartFailure } from './hosted-worker'
import {
  cancelHostIdleExit,
  dispatchHostSpawn,
  dropHostJobs,
  flushHostAcks,
  HOST_HELPERS,
  hostOutdated,
  leaveOutdatedHost,
  queueHostAck,
  recordHostHeapSample,
  scheduleHostExit,
  spawnUtilityWorkerHostProcess,
  stopChild,
  type Host,
  type UtilityWorkerBundleState,
  type UtilityWorkerHostChild,
  type UtilityWorkerHostLauncher
} from './utility-worker-host-process'
import {
  recordUtilityWorkerHeapPressure,
  utilityWorkerHostExitData,
  utilityWorkerOutOfMemoryData
} from './utility-worker-heap-report'
import {
  UtilityWorkerHostPausedError,
  type HostedWorkerThread,
  type UtilityWorkerHostEvent,
  type UtilityWorkerHostRequest,
  type UtilityWorkerSpawn
} from './utility-worker-host-protocol'
import { toError } from '#shared/errors/to-error'

/** A host that cannot start in time loses its workers to in-process threads. */
const HOST_READY_TIMEOUT_MS = 4_000
/** After local work moves, backend jobs can still wait for the helper. */
const HOST_READY_GRACE_MS = 60_000
// A slow start retries later, not never: in-process readers are back in main's V8 cage.
const RETRY_FIRST_MS = 1_000
const RETRY_MAX_MS = 60_000

type RemoteWorkerEvent = BackendHeavyWorkerEndReason | 'terminating' | 'unanswered'

// When a fresh host fails the same way, the cause is the machine: don't fork one per request.
const HOST_REPLACE_INTERVAL_MS = 10_000

/**
 * Runs worker threads in one Electron utility process. Electron main and its worker threads share
 * one V8 pointer cage (~3.25 GB), so a worker's heap there can push main into a fatal OOM; here it
 * has its own, and a host OOM only fails the workers it holds. Each worker talks to its consumer
 * over its own MessagePort; main only starts, counts and stops the process.
 */
export class UtilityWorkerHost {
  private host?: Host
  /** An entry that cannot load in the host never will; a slow or dead start may recover. */
  private readonly neverHost = new Set<string>()
  /** Electron stops utility processes as it quits; those exits are not failures. */
  private quitting = false
  /** Latched once the installed bundle diverges from this process; keeps reads in-process. */
  private bundleFallback = false
  private stuckStarts = 0
  private retryAt = 0
  private retryMs = 0
  private replaceAt = 0
  private nextId = 0
  private readonly crashLoop?: UtilityWorkerHostCrashLoop

  constructor(
    private readonly serviceName: string,
    private readonly entryPath: () => string,
    private readonly spawnInProcess: (spawn: UtilityWorkerSpawn) => Worker,
    /** The owner's account of what this host's workers were doing, for exit and OOM breadcrumbs. */
    private readonly exitContext?: (
      workers: readonly HostedWorkerThread[]
    ) => CrashReportBreadcrumbData,
    crashCap?: UtilityWorkerHostCrashCap,
    /** Serialized reply bytes main may hold unconsumed; past it the host holds replies itself. */
    private readonly relayBudgetBytes?: number,
    private readonly slowStartProgram: SlowProcessStartProgram = 'runtime_other',
    private readonly launcher: UtilityWorkerHostLauncher = { keepThread: false, refusals: 0 }
  ) {
    this.crashLoop = crashCap && new UtilityWorkerHostCrashLoop(serviceName, crashCap)
    app.once('will-quit', () => {
      this.quitting = true
      if (this.host && !this.host.retired) {
        if (this.host.ready) {
          flushHostAcks(this.host)
        } else {
          HOST_HELPERS.drainPending(this.host, (host) => this.retire(host))
        }
      }
    })
  }

  spawn(spawn: UtilityWorkerSpawn): HostedWorkerThread {
    this.crashLoop?.throwIfPaused()
    if (
      this.bundleFallback ||
      this.neverHost.has(spawn.filename) ||
      Date.now() < this.retryAt ||
      this.host?.overdue ||
      this.stuckStarts >= 2
    ) {
      return this.spawnInProcess(spawn)
    }
    let host: Host
    try {
      host = this.liveHost()
    } catch {
      return this.spawnInProcess(spawn)
    }
    const id = ++this.nextId
    const { port1, port2 } = new MessageChannelMain()
    const worker = new HostedWorker(id, spawn, port2, this.serviceName, {
      startFailed: (error) => this.startFailed(host, worker, error),
      // Counted before its consumer hears, so a retry can't start a host past the cap; its exit
      // is still on the way, and a request arriving meanwhile must start a fresh host.
      portLost: () => {
        if (!host.retired && host.ready) {
          host.exitContext ??= this.exitContext?.([...host.workers.values()])
          this.countLoss(host)
          if (this.host === host) {
            this.host = undefined
          }
        }
      },
      terminating: () => {
        if (host.ready && worker.unanswered) {
          this.detach(host)
        }
        this.scheduleIdleExit(host)
      },
      outOfMemory: () => this.workerOutOfMemory(host, worker),
      // A lost host keeps its workers listed for the exit breadcrumb; retiring it clears them.
      exited: (exited) => {
        flushHostAcks(host)
        if (!host.lossCounted && host.workers.get(id) === exited) {
          host.workers.delete(id)
          this.scheduleIdleExit(host)
        }
      },
      ack: (seq) => queueHostAck(host, seq),
      outdated: () => hostOutdated(host)
    })
    host.workers.set(id, worker)
    cancelHostIdleExit(host)
    // Shared memory can't cross into the host; only an in-process worker gets these.
    const { inProcessWorkerData: _inProcess, ...hosted } = spawn
    const request: Extract<UtilityWorkerHostRequest, { type: 'spawn' }> = {
      type: 'spawn',
      id,
      ...hosted
    }
    try {
      dispatchHostSpawn(host, request, port1)
    } catch (error) {
      worker.finish(1)
      throw error
    }
    return worker
  }

  /** Only the consumer owns the port. A failed handoff must never replay work in main. */
  spawnRemote(
    spawn: UtilityWorkerSpawn,
    transfer: (port: MessagePortMain) => void,
    failed: (error: Error) => void
  ): (reason: RemoteWorkerEvent) => void {
    this.crashLoop?.throwIfPaused()
    if (this.bundleFallback || Date.now() < this.retryAt || this.stuckStarts >= 2) {
      throw new Error(`${this.serviceName} stopped`)
    }
    const host = this.liveHost()
    const id = ++this.nextId
    const { port1, port2 } = new MessageChannelMain()
    host.remote.set(id, { id, name: spawn.name, fail: failed })
    cancelHostIdleExit(host)
    const notify = (reason: RemoteWorkerEvent): void => {
      const queued = host.queued.findIndex(({ request }) => request.id === id)
      if (queued !== -1) {
        host.queued.splice(queued, 1)[0]!.port.close()
        host.remote.delete(id)
        return
      }
      const remote = host.remote.get(id)
      if (!remote) {
        return
      }
      if (reason === 'terminating' || reason === 'unanswered') {
        remote.terminating = true
        if (host.ready && reason === 'unanswered') {
          this.detach(host)
        }
        this.scheduleIdleExit(host)
        return
      }
      host.remote.delete(id)
      if (reason === 'lost' && host.ready) {
        // Port close can precede the process exit that records these jobs.
        ;(host.lostRemote ??= []).push({ id, name: spawn.name })
        this.countLoss(host)
        if (this.host === host) {
          this.host = undefined
        }
      } else if (reason === 'start-failed') {
        HOST_HELPERS.startFailure(this.serviceName, host, spawn.name)
      } else if (
        (reason === 'oom' || isResourceStartFailure(reason)) &&
        !host.lossCounted &&
        !this.quitting
      ) {
        recordDurableCrashBreadcrumb('worker_thread_failed', {
          serviceName: this.serviceName,
          role: spawn.name,
          code: reason === 'oom' ? 'ERR_WORKER_OUT_OF_MEMORY' : reason
        })
        this.crashLoop?.record()
        if (reason !== 'oom') {
          this.detach(host)
        }
      }
      this.scheduleIdleExit(host)
    }
    try {
      transfer(port2)
      dispatchHostSpawn(host, { type: 'spawn', id, backendOwned: true, ...spawn }, port1)
    } catch (error) {
      port1.close()
      port2.close()
      notify('exit')
      throw error
    }
    return notify
  }

  get pauseMessage(): string | null {
    return this.crashLoop?.pauseMessage ?? null
  }

  /** A user asked again: clear the crash history and let the next spawn start a fresh host. */
  retry(): void {
    this.crashLoop?.retry()
  }

  private liveHost(): Host {
    const host = this.host
    const exit = () => host && this.retireAndStop(host)
    if (host && !host.retired && !leaveOutdatedHost(host, this.launcher, exit)) {
      return host
    }
    return this.startHost()
  }

  private startHost(): Host {
    const checkBundle = this.launcher.checkBundle
    const child = checkBundle ? undefined : this.spawnChild()
    const host = HOST_HELPERS.createPending()
    this.host = host
    if (!checkBundle) {
      this.attachChild(host, child!)
      return host
    }
    host.readyTimer = setTimeout(() => this.giveUp(host, 'ready-timeout'), HOST_READY_TIMEOUT_MS)
    this.checkBundleThen(host, checkBundle, () => {
      const launched = this.spawnChild(host)
      if (launched) {
        this.attachChild(host, launched)
      }
    })
    return host
  }

  private spawnChild(pendingHost?: Host): UtilityWorkerHostChild | undefined {
    try {
      return spawnUtilityWorkerHostProcess(this.serviceName, this.entryPath(), this.launcher)
    } catch (error) {
      if (error instanceof RuntimeIpcLaunchError) {
        HOST_HELPERS.slowStart(this.slowStartProgram, this.quitting, error, 'failed')
      }
      this.backOff()
      if (!pendingHost) {
        throw error
      }
      HOST_HELPERS.unavailable(this.serviceName, pendingHost, 'launch-failed', this.retryMs)
      this.fallbackPendingHost(pendingHost, toError(error))
      return undefined
    }
  }

  private attachChild(host: Host, child: UtilityWorkerHostChild): void {
    HOST_HELPERS.attachChild(
      host,
      child,
      this.serviceName,
      (event) => this.receive(host, event),
      (code) => this.exited(host, code)
    )
    clearTimeout(host.readyTimer)
    const workerLaunch = child.launchThread === 'worker'
    host.readyTimer = setTimeout(
      () => (workerLaunch ? this.moveWaitingInProcess(host) : this.giveUp(host, 'ready-timeout')),
      HOST_READY_TIMEOUT_MS
    )
  }

  private receive(host: Host, event: UtilityWorkerHostEvent): void {
    if (host.retired) {
      return
    }
    if (event.type === 'heap') {
      recordHostHeapSample(host, event.report, () => this.retireAndStop(host))
      recordUtilityWorkerHeapPressure(this.serviceName, event.report, [
        ...host.workers.values(),
        ...host.remote.values()
      ])
      return
    }
    if (host.ready || host.verifyingReady) {
      return
    }
    const checkBundle = this.launcher.checkBundle
    if (!checkBundle) {
      this.completeReady(host)
      return
    }
    host.verifyingReady = true
    this.checkBundleThen(host, checkBundle, () => this.completeReady(host))
  }

  private completeReady(host: Host): void {
    if (host.retired || host.ready || !host.child) {
      return
    }
    clearTimeout(host.readyTimer)
    host.readyTimer = undefined
    const wasOverdue = host.overdue
    host.ready = true
    host.verifyingReady = false
    host.overdue = false
    this.retryMs = 0
    const outcome = wasOverdue ? 'moved_in_process' : 'used'
    HOST_HELPERS.slowStart(this.slowStartProgram, this.quitting, host.child, outcome)
    HOST_HELPERS.flushReady(host, this.relayBudgetBytes, () => this.scheduleIdleExit(host))
    if (host.workers.size === 0) {
      this.scheduleIdleExit(host)
    }
  }

  private checkBundleThen(
    host: Host,
    checkBundle: () => Promise<UtilityWorkerBundleState>,
    onAdmitted: () => void
  ): void {
    void checkBundle()
      .catch(() => 'missing' as const)
      .then((state) => {
        if ((state === 'replaced' || state === 'unknown') && !this.bundleFallback) {
          this.bundleFallback = true
          HOST_HELPERS.bundleReplaced(this.serviceName, state)
        }
        if (host.retired) {
          return
        }
        if (this.quitting) {
          HOST_HELPERS.drainPending(host, (pending) => this.retire(pending))
        } else if (state !== 'unchanged') {
          this.fallbackPendingHost(host)
        } else {
          onAdmitted()
        }
      })
      .catch(() => {})
  }

  private fallbackPendingHost(host: Host, error?: Error): void {
    HOST_HELPERS.drainPending(
      host,
      (pending, err) => this.retire(pending, err),
      (worker) => this.adoptOrFail(worker),
      error
    )
  }

  private backOff(): void {
    this.retryMs = Math.min(Math.max(this.retryMs * 2, RETRY_FIRST_MS), RETRY_MAX_MS)
    this.retryAt = Date.now() + this.retryMs
  }

  private countLoss(host: Host): void {
    if (!host.lossCounted && !this.quitting) {
      host.lossCounted = true
      this.crashLoop?.record()
    }
  }

  /** Only this entry moves in-process: it never loaded, so it never ran; the host's others did. */
  private startFailed(
    host: Host,
    worker: HostedWorker,
    error: NodeJS.ErrnoException | undefined
  ): void {
    host.workers.delete(worker.id)
    if (isResourceStartFailure(error?.code)) {
      this.workerOutOfMemory(host, worker, error.code)
      // Before its consumer hears, so a retry starts in a fresh host.
      this.detach(host)
      worker.fail(error, 1)
    } else {
      this.neverHost.add(worker.spawn.filename)
      HOST_HELPERS.startFailure(this.serviceName, host, worker.spawn.name)
      this.adoptOrFail(worker)
    }
    this.scheduleIdleExit(host)
  }

  private adoptOrFail(worker: HostedWorker): void {
    const paused = this.pauseMessage
    if (paused !== null) {
      // Paused work never moves into main, which shares the V8 cage the host keeps it out of.
      worker.fail(new UtilityWorkerHostPausedError(paused), 1)
      return
    }
    try {
      worker.adopt(this.spawnInProcess(worker.spawn))
    } catch (error) {
      worker.fail(toError(error), 1)
    }
  }

  /** The host outlives a worker's own OOM, so no exit breadcrumb would name what it was doing. */
  private workerOutOfMemory(host: Host, worker: HostedWorker, code?: string): void {
    // A lost host's exit breadcrumb already names its workers' reads.
    if (!this.quitting && !host.lossCounted) {
      recordDurableCrashBreadcrumb('worker_thread_failed', {
        ...utilityWorkerOutOfMemoryData(this.serviceName, worker, host.heap, code),
        // Before the worker fails, which ends what its owner was waiting on.
        ...this.exitContext?.([worker])
      })
    }
    // A worker's own failure, heard while its host drains, is part of the host loss already counted.
    if (!host.lossCounted) {
      this.crashLoop?.record()
    }
  }

  /** New workers get a fresh host; this one's live workers finish where they are. */
  private detach(host: Host): void {
    if (this.host === host && Date.now() >= this.replaceAt) {
      this.replaceAt = Date.now() + HOST_REPLACE_INTERVAL_MS
      this.host = undefined
      host.detached = true
    }
  }

  private scheduleIdleExit(host: Host): void {
    scheduleHostExit(host, () => this.retireAndStop(host))
  }

  private retireAndStop(host: Host): void {
    const unanswered = [...host.workers.values()]
    this.retire(host)
    stopChild(host)
    for (const worker of unanswered) {
      worker.finish(0)
    }
  }

  /** Moves waiting workers in-process without killing a helper whose creation is merely slow. */
  private moveWaitingInProcess(host: Host): void {
    host.readyTimer = undefined
    if (host.retired || host.ready) {
      return
    }
    host.overdue = true
    HOST_HELPERS.unavailable(this.serviceName, host, 'ready-timeout', null)
    HOST_HELPERS.drainLocal(host, (worker) => this.adoptOrFail(worker))
    const child = host.child
    host.readyTimer = setTimeout(() => {
      if (child) {
        this.stuckStarts += 1
        child.once('exit', () => {
          this.stuckStarts -= 1
        })
      }
      this.giveUp(host, 'ready-timeout')
    }, HOST_READY_GRACE_MS)
    host.readyTimer.unref?.()
  }

  /** A host that never got ready never received a spawn, so its workers move in-process unrun. */
  private giveUp(host: Host, reason: 'ready-timeout' | 'exited-before-ready'): void {
    if (host.retired) {
      return
    }
    if (host.child) {
      const outcome =
        reason === 'ready-timeout' && host.child.pid !== undefined ? 'replaced' : 'failed'
      HOST_HELPERS.slowStart(this.slowStartProgram, this.quitting, host.child, outcome)
    }
    this.backOff()
    HOST_HELPERS.unavailable(this.serviceName, host, reason, this.retryMs)
    this.fallbackPendingHost(host)
  }

  private exited(host: Host, code: number): void {
    if (host.retired) {
      return
    }
    if (!host.ready) {
      this.giveUp(host, 'exited-before-ready')
      return
    }
    const workers = [...host.workers.values()]
    const reported = [...workers, ...host.remote.values(), ...(host.lostRemote ?? [])]
    const error = new Error(`${this.serviceName} exited (${code})`)
    this.retire(host, error)
    if (!this.quitting) {
      recordDurableCrashBreadcrumb('utility_worker_host_exited', {
        ...utilityWorkerHostExitData(this.serviceName, code, reported, host.heap),
        // Before the workers fail, which ends what their owners were waiting on.
        ...(host.exitContext ?? this.exitContext?.(workers))
      })
    }
    // Counted before consumers hear, so none of them can start a host past the cap.
    this.countLoss(host)
    for (const worker of workers) {
      worker.failAfterDrain(error, code)
    }
  }

  private retire(host: Host, error?: Error): void {
    flushHostAcks(host)
    host.retired = true
    clearTimeout(host.readyTimer)
    host.readyTimer = undefined
    cancelHostIdleExit(host)
    host.workers.clear()
    dropHostJobs(host, error ?? new Error(`${this.serviceName} stopped`))
    if (this.host === host) {
      this.host = undefined
    }
  }
}
