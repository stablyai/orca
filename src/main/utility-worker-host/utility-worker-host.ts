import type { BackendHeavyWorkerEndReason } from '#shared/backend/backend-runtime-contract'
import type { Worker } from 'node:worker_threads'
import { app, MessageChannelMain, type MessagePortMain } from 'electron'
import type { CrashReportBreadcrumbData } from '#shared/crash-reporting/crash-reporting'
import { RuntimeIpcLaunchError } from '../backend-desktop/runtime-ipc-host'
import { recordDurableCrashBreadcrumb } from '../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import {
  trackSlowProcessStart,
  type SlowProcessStartOutcome,
  type SlowProcessStartProgram
} from '../telemetry/slow-process-start-telemetry'
import {
  UtilityWorkerHostCrashLoop,
  type UtilityWorkerHostCrashCap
} from './utility-worker-host-crash-loop'
import { HostedWorker } from './hosted-worker'
import {
  cancelHostIdleExit,
  flushHostAcks,
  queueHostAck,
  recordHostHeapSample,
  scheduleDetachedHostExit,
  scheduleHostIdleExit,
  spawnUtilityWorkerHostProcess,
  stopChild,
  type Host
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
/** Once a host process exists, failing to report ready within this window means it is stuck. */
const HOST_STUCK_AFTER_SPAWN_TIMEOUT_MS = 60_000
// A slow start retries later, not never: in-process readers are back in main's V8 cage.
const RETRY_FIRST_MS = 1_000
const RETRY_MAX_MS = 60_000

/** Electron stops utility processes as it quits; those exits are not failures. */
let quitting = false

/** A new thread that can't get memory in a crowded host could load in a healthy one. */
const RESOURCE_START_FAILURES = new Set(['ERR_WORKER_OUT_OF_MEMORY', 'ERR_WORKER_INIT_FAILED'])
/** A worker silent this long when its owner gives up means its host may no longer start threads. */
const WORKER_UNANSWERED_MS = 5_000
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
    private readonly options?: { keepThread: boolean }
  ) {
    this.crashLoop = crashCap && new UtilityWorkerHostCrashLoop(serviceName, crashCap)
    app.once('will-quit', () => {
      quitting = true
      if (this.host && !this.host.retired) {
        flushHostAcks(this.host)
      }
    })
  }

  spawn(spawn: UtilityWorkerSpawn): HostedWorkerThread {
    this.crashLoop?.throwIfPaused()
    if (this.neverHost.has(spawn.filename) || Date.now() < this.retryAt || this.host?.overdue) {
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
        if (host.ready && !worker.heard && Date.now() - worker.spawnedAt >= WORKER_UNANSWERED_MS) {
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
      ack: (seq) => queueHostAck(host, seq)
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
      this.dispatch(host, request, port1)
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
  ): (reason: BackendHeavyWorkerEndReason) => void {
    this.crashLoop?.throwIfPaused()
    if (Date.now() < this.retryAt || this.host?.overdue) {
      throw new Error(`${this.serviceName} stopped`)
    }
    const host = this.liveHost()
    const id = ++this.nextId
    const { port1, port2 } = new MessageChannelMain()
    host.remote.set(id, { id, name: spawn.name, fail: failed })
    cancelHostIdleExit(host)
    const end = (reason: BackendHeavyWorkerEndReason): void => {
      if (!host.remote.delete(id)) {
        return
      }
      const queued = host.queued.findIndex(({ request }) => request.id === id)
      if (queued !== -1) {
        host.queued.splice(queued, 1)[0]!.port.close()
      }
      if (reason === 'lost' && host.ready) {
        // Port close can precede the process exit that records these jobs.
        ;(host.lostRemote ??= []).push({ id, name: spawn.name })
        this.countLoss(host)
        if (this.host === host) {
          this.host = undefined
        }
      } else if (reason === 'start-failed') {
        this.recordStartFailure(host, spawn.name)
      } else if (reason === 'oom' && !host.lossCounted && !quitting) {
        recordDurableCrashBreadcrumb('worker_thread_failed', {
          serviceName: this.serviceName,
          role: spawn.name,
          code: 'ERR_WORKER_OUT_OF_MEMORY'
        })
        this.crashLoop?.record()
      }
      this.scheduleIdleExit(host)
    }
    try {
      transfer(port2)
      this.dispatch(host, { type: 'spawn', id, backendOwned: true, ...spawn }, port1)
    } catch (error) {
      port1.close()
      port2.close()
      end('exit')
      throw error
    }
    return end
  }

  private dispatch(
    host: Host,
    request: Extract<UtilityWorkerHostRequest, { type: 'spawn' }>,
    port1: MessagePortMain
  ): void {
    if (host.ready) {
      try {
        host.child.postMessage(request, [port1])
      } catch (error) {
        // Uncloneable workerData throws here, as a node Worker's constructor would.
        port1.close()
        throw error
      }
    } else {
      host.queued.push({ request, port: port1 })
    }
  }

  get pauseMessage(): string | null {
    return this.crashLoop?.pauseMessage ?? null
  }

  /** A user asked again: clear the crash history and let the next spawn start a fresh host. */
  retry(): void {
    this.crashLoop?.retry()
  }

  private liveHost(): Host {
    if (this.host && !this.host.retired) {
      return this.host
    }
    let child: Host['child']
    try {
      child = spawnUtilityWorkerHostProcess(this.serviceName, this.entryPath(), this.options)
    } catch (error) {
      if (error instanceof RuntimeIpcLaunchError) {
        this.recordSlowStart(error, 'failed')
      }
      this.backOff()
      throw error
    }
    const workerLaunch = child.launchThread === 'worker'
    const host: Host = {
      child,
      ready: false,
      overdue: false,
      queued: [],
      workers: new Map(),
      remote: new Map(),
      pendingAcks: [],
      retired: false,
      lossCounted: false,
      peakHeapBytes: 0,
      idleExitShortened: false,
      readyTimer: setTimeout(
        () => (workerLaunch ? this.moveWaitingInProcess(host) : this.giveUp(host, 'ready-timeout')),
        HOST_READY_TIMEOUT_MS
      )
    }
    this.host = host
    if (workerLaunch) {
      child.once('spawn', () => {
        if (!host.retired && !host.ready && !host.stuckTimer) {
          host.stuckTimer = setTimeout(
            () => this.giveUp(host, 'ready-timeout'),
            HOST_STUCK_AFTER_SPAWN_TIMEOUT_MS
          )
          host.stuckTimer.unref?.()
        }
      })
    }
    child.stderr?.on('data', (chunk: Buffer) => {
      console.error(`[${this.serviceName}]`, String(chunk).trimEnd())
    })
    child.on('message', (event: UtilityWorkerHostEvent) => this.receive(host, event))
    // A V8 fatal error is always followed by exit, which reports it; unheard, it would throw in main.
    child.on('error', () => undefined)
    child.on('exit', (code) => this.exited(host, code))
    return host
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
    if (host.ready) {
      return
    }
    clearTimeout(host.readyTimer)
    host.readyTimer = undefined
    clearTimeout(host.stuckTimer)
    host.stuckTimer = undefined
    const wasOverdue = host.overdue
    host.ready = true
    host.overdue = false
    this.retryMs = 0
    this.recordSlowStart(host.child, wasOverdue ? 'moved_in_process' : 'used')
    if (this.relayBudgetBytes !== undefined) {
      // Before any spawn, so no worker's reply is ever relayed past an unset budget.
      host.child.postMessage({ type: 'budget', bytes: this.relayBudgetBytes })
    }
    for (const { request, port } of host.queued.splice(0)) {
      const worker = host.workers.get(request.id)
      if (worker?.terminating) {
        worker.finish(0)
        port.close()
        continue
      }
      try {
        host.child.postMessage(request, [port])
      } catch (error) {
        // One spawn that can't be sent must not strand the ones queued behind it.
        port.close()
        host.remote.get(request.id)?.fail(toError(error))
        host.remote.delete(request.id)
        this.scheduleIdleExit(host)
        worker?.fail(toError(error), 1)
      }
    }
    if (host.workers.size === 0) {
      this.scheduleIdleExit(host)
    }
  }

  private backOff(): void {
    this.retryMs = Math.min(Math.max(this.retryMs * 2, RETRY_FIRST_MS), RETRY_MAX_MS)
    this.retryAt = Date.now() + this.retryMs
  }

  private countLoss(host: Host): void {
    if (!host.lossCounted && !quitting) {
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
    if (error?.code && RESOURCE_START_FAILURES.has(error.code)) {
      this.workerOutOfMemory(host, worker, error.code)
      // Before its consumer hears, so a retry starts in a fresh host.
      this.detach(host)
      worker.fail(error, 1)
    } else {
      this.neverHost.add(worker.spawn.filename)
      this.recordStartFailure(host, worker.spawn.name)
      this.adoptOrFail(worker)
    }
    this.scheduleIdleExit(host)
  }

  private recordStartFailure(host: Host, role: UtilityWorkerSpawn['name']): void {
    recordDurableCrashBreadcrumb('utility_worker_host_unavailable', {
      serviceName: this.serviceName,
      reason: 'worker-start-failed',
      role,
      workers: host.workers.size + host.remote.size,
      retryMs: null
    })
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
    if (!quitting && !host.lossCounted) {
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
    const schedule = host.detached ? scheduleDetachedHostExit : scheduleHostIdleExit
    schedule(host, () => this.retireAndStop(host))
  }

  private retireAndStop(host: Host): void {
    const unanswered = [...host.workers.values()]
    this.retire(host)
    stopChild(host)
    for (const worker of unanswered) {
      worker.finish(0)
    }
  }

  private recordSlowStart(
    source: { readonly launchThread?: 'worker' | 'main'; readonly creationMs?: number },
    outcome: SlowProcessStartOutcome
  ): void {
    if (quitting || !source.launchThread || source.creationMs === undefined) {
      return
    }
    trackSlowProcessStart({
      program: this.slowStartProgram,
      thread: source.launchThread,
      outcome,
      durationMs: source.creationMs
    })
  }

  private recordUnavailable(host: Host, reason: string, retryMs: number | null): void {
    recordDurableCrashBreadcrumb('utility_worker_host_unavailable', {
      serviceName: this.serviceName,
      reason,
      workers: host.workers.size + host.remote.size,
      ...Object.fromEntries(
        [...host.remote.values()].map(({ name }, i) => [`w${host.workers.size + i}_role`, name])
      ),
      retryMs
    })
  }

  private drainPendingWorkers(workers: readonly HostedWorker[], queued: Host['queued']): void {
    for (const worker of workers) {
      if (worker.terminating) {
        worker.finish(0)
      } else {
        // One worker that can't start in-process must not strand the rest.
        this.adoptOrFail(worker)
      }
    }
    for (const { port } of queued) {
      port.close()
    }
  }

  /** Moves waiting workers in-process without killing a helper whose creation is merely slow. */
  private moveWaitingInProcess(host: Host): void {
    host.readyTimer = undefined
    if (host.retired || host.ready) {
      return
    }
    host.overdue = true
    this.recordUnavailable(host, 'ready-timeout', null)
    const workers = [...host.workers.values()]
    host.workers.clear()
    this.failRemote(host)
    this.drainPendingWorkers(workers, host.queued.splice(0))
  }

  /** A host that never got ready never received a spawn, so its workers move in-process unrun. */
  private giveUp(host: Host, reason: 'ready-timeout' | 'exited-before-ready'): void {
    if (host.retired) {
      return
    }
    this.recordSlowStart(
      host.child,
      reason === 'ready-timeout' && host.child.pid !== undefined ? 'replaced' : 'failed'
    )
    this.backOff()
    this.recordUnavailable(host, reason, this.retryMs)
    const workers = [...host.workers.values()]
    const queued = host.queued.splice(0)
    this.retire(host)
    stopChild(host)
    this.drainPendingWorkers(workers, queued)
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
    if (!quitting) {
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

  private failRemote(host: Host, error?: Error): void {
    for (const { fail } of host.remote.values()) {
      fail(error ?? new Error(`${this.serviceName} stopped`))
    }
    host.remote.clear()
  }

  private retire(host: Host, error?: Error): void {
    flushHostAcks(host)
    host.retired = true
    clearTimeout(host.readyTimer)
    host.readyTimer = undefined
    clearTimeout(host.stuckTimer)
    host.stuckTimer = undefined
    cancelHostIdleExit(host)
    host.workers.clear()
    this.failRemote(host, error)
    for (const { port } of host.queued.splice(0)) {
      port.close()
    }
    if (this.host === host) {
      this.host = undefined
    }
  }
}
