import { utilityProcess, type MessagePortMain, type UtilityProcess } from 'electron'
import type { CrashReportBreadcrumbData } from '#shared/crash-reporting/crash-reporting'
import { toError } from '#shared/errors/to-error'
import {
  bunAotRuntimeProvenReady,
  resolveReadyDesktopBunAotRuntimePath
} from '#shared/runtime/desktop-bun-aot-runtime'
import { launchRuntimeIpcHost, type RuntimeIpcLauncher } from '../backend-desktop/runtime-ipc-host'
import { recordDurableCrashBreadcrumb } from '../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import {
  trackSlowProcessStart,
  type SlowProcessStartOutcome,
  type SlowProcessStartProgram
} from '../telemetry/slow-process-start-telemetry'
import { withInheritedWorkerCompileCacheEnv } from '../worker-threads/worker-compile-cache-env'
import type { HostedWorker } from './hosted-worker'
import {
  utilityWorkerHostExitData,
  utilityWorkerOutOfMemoryData
} from './utility-worker-heap-report'
import {
  utilityWorkerHeapTotal,
  type UtilityWorkerHeapReport,
  type UtilityWorkerHostEvent,
  type UtilityWorkerHostRequest,
  type UtilityWorkerSpawn
} from './utility-worker-host-protocol'

export type UtilityWorkerHostChild = UtilityProcess & {
  readonly launchThread?: 'worker' | 'main'
  readonly creationMs?: number
}

/** One utility process a UtilityWorkerHost started, and the workers it holds. */
export type Host = {
  child?: UtilityWorkerHostChild
  ready: boolean
  verifyingReady: boolean
  overdue: boolean
  queued: { request: Extract<UtilityWorkerHostRequest, { type: 'spawn' }>; port: MessagePortMain }[]
  workers: Map<number, HostedWorker>
  readyTimer?: ReturnType<typeof setTimeout>
  remote: Map<
    number,
    {
      id: number
      name: UtilityWorkerSpawn['name']
      terminating?: boolean
      fail: (error: Error) => void
    }
  >
  lostRemote?: { id: number; name: UtilityWorkerSpawn['name'] }[]
  idleTimer?: ReturnType<typeof setTimeout>
  pendingAcks: number[]
  ackImmediate?: ReturnType<typeof setImmediate>
  retired: boolean
  /** Its loss is counted once, by whichever of port close or process exit main hears first. */
  lossCounted: boolean
  /** The owner's context, taken at the first port close, before any worker fails. */
  exitContext?: CrashReportBreadcrumbData
  heap?: UtilityWorkerHeapReport
  /** Highest sampled total heap in this host process; triggers faster idle exit after bursts. */
  peakHeapBytes: number
  idleExitShortened: boolean
  /** Replaced for new work; it stops once its last live worker ends. */
  detached?: boolean
}

export type UtilityWorkerBundleState = 'unchanged' | 'replaced' | 'missing' | 'unknown'

export type UtilityWorkerHostLauncher = RuntimeIpcLauncher & {
  /** Its owner closes workers on an outdated host as they go idle, so two hosts overlap briefly. */
  replacesBusyHost?: true
  /** Verifies the installed bundle matches this running process before using a host. */
  checkBundle?: () => Promise<UtilityWorkerBundleState>
}

/** Started on Electron before macOS had scanned Bun. */
const startedWithoutBun = new WeakSet<UtilityWorkerHostChild>()

function dropHostJobs(host: Host, error: Error): void {
  for (const { fail } of host.remote.values()) {
    fail(error)
  }
  host.remote.clear()
  for (const { port } of host.queued.splice(0)) {
    port.close()
  }
}

function drainWorkers(
  workers: readonly HostedWorker[],
  queued: Host['queued'],
  onWorker: (worker: HostedWorker) => void
): void {
  for (const worker of workers) {
    onWorker(worker)
  }
  for (const { port } of queued) {
    port.close()
  }
}

const HOST_IDLE_EXIT_MS = 30_000
const HOST_HIGH_MEMORY_IDLE_BYTES = 128 * 2 ** 20
const HOST_HIGH_MEMORY_IDLE_EXIT_MS = 2_000
const DETACHED_HOST_EXIT_MS = 2_000

/** Exits bloated idle hosts quickly so burst allocator pages return to the OS. */
function scheduleHostIdleExit(host: Host, onIdle: () => void): void {
  if (host.retired || !host.ready || host.workers.size + host.remote.size > 0 || host.idleTimer) {
    return
  }
  const highMemory = host.peakHeapBytes >= HOST_HIGH_MEMORY_IDLE_BYTES
  host.idleExitShortened = highMemory
  host.idleTimer = setTimeout(
    () => {
      if (!host.retired && host.workers.size + host.remote.size === 0) {
        onIdle()
      }
    },
    highMemory ? HOST_HIGH_MEMORY_IDLE_EXIT_MS : HOST_IDLE_EXIT_MS
  )
  host.idleTimer.unref?.()
}

/** A detached host may never confirm a terminate, so workers already told to stop don't hold it. */
function scheduleDetachedHostExit(host: Host, onExit: () => void): void {
  if (
    host.retired ||
    host.idleTimer ||
    host.workers.values().some((w) => !w.terminating) ||
    host.remote.values().some((w) => !w.terminating)
  ) {
    return
  }
  host.idleTimer = setTimeout(onExit, DETACHED_HOST_EXIT_MS)
  host.idleTimer.unref?.()
}

export const HOST_PROCESS = {
  createPending(): Host {
    return {
      ready: false,
      verifyingReady: false,
      overdue: false,
      queued: [],
      workers: new Map(),
      remote: new Map(),
      pendingAcks: [],
      retired: false,
      lossCounted: false,
      peakHeapBytes: 0,
      idleExitShortened: false
    }
  },
  spawnChild(
    serviceName: string,
    entryPath: string,
    launcher: RuntimeIpcLauncher
  ): UtilityWorkerHostChild {
    const desktopAotRuntime = resolveReadyDesktopBunAotRuntimePath()
    if (desktopAotRuntime) {
      const bridge = launchRuntimeIpcHost(desktopAotRuntime, 'utility-worker-host-entry', launcher)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createBackendParentIpcBridge implements every UtilityProcess method and event consumed by UtilityWorkerHost.
      return bridge as unknown as UtilityWorkerHostChild
    }
    const child = utilityProcess.fork(entryPath, [], {
      serviceName,
      // Thin IPC relay host (worker_threads inside already cap young-gen at 4 MB); Electron utilityProcess requires --js-flags.
      execArgv: ['--js-flags=--max-semi-space-size=4'],
      ...withInheritedWorkerCompileCacheEnv(),
      stdio: ['ignore', 'ignore', 'pipe']
    })
    startedWithoutBun.add(child)
    return child
  },
  attachChild(
    host: Host,
    child: UtilityWorkerHostChild,
    serviceName: string,
    onMessage: (event: UtilityWorkerHostEvent) => void,
    onExit: (code: number) => void
  ): void {
    host.child = child
    child.stderr?.on('data', (chunk: Buffer) => {
      console.error(`[${serviceName}]`, String(chunk).trimEnd())
    })
    child.on('message', onMessage)
    // A V8 fatal error is always followed by exit, which reports it; unheard, it would throw in main.
    child.on('error', () => undefined)
    child.on('exit', onExit)
  },
  outdated: (host: Host): boolean =>
    !host.retired &&
    host.child !== undefined &&
    startedWithoutBun.has(host.child) &&
    bunAotRuntimeProvenReady(),
  /** True once new work should start a host on Bun; this one's live workers finish where they are. */
  leaveOutdated(
    host: Host,
    { replacesBusyHost }: UtilityWorkerHostLauncher,
    onExit: () => void
  ): boolean {
    const busy =
      host.remote.size > 0 || host.workers.values().some((worker) => !worker.terminating)
    if (!host.ready || !HOST_PROCESS.outdated(host) || (busy && !replacesBusyHost)) {
      return false
    }
    host.detached = true
    HOST_PROCESS.cancelIdleExit(host)
    scheduleDetachedHostExit(host, onExit)
    return true
  },
  dispatchSpawn(
    host: Host,
    request: Extract<UtilityWorkerHostRequest, { type: 'spawn' }>,
    port1: MessagePortMain
  ): void {
    if (host.ready && host.child) {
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
  },
  flushReady(host: Host, relayBudgetBytes: number | undefined, onSpawnError: () => void): void {
    const child = host.child
    if (!child) {
      return
    }
    if (relayBudgetBytes !== undefined) {
      // Before any spawn, so no worker's reply is ever relayed past an unset budget.
      child.postMessage({ type: 'budget', bytes: relayBudgetBytes })
    }
    for (const { request, port } of host.queued.splice(0)) {
      const worker = host.workers.get(request.id)
      if (worker?.terminating) {
        worker.finish(0)
        port.close()
        continue
      }
      try {
        child.postMessage(request, [port])
      } catch (error) {
        // One spawn that can't be sent must not strand the ones queued behind it.
        port.close()
        host.remote.get(request.id)?.fail(toError(error))
        host.remote.delete(request.id)
        onSpawnError()
        worker?.fail(toError(error), 1)
      }
    }
  },
  retire(host: Host, serviceName: string, error?: Error): void {
    HOST_PROCESS.flushAcks(host)
    host.retired = true
    clearTimeout(host.readyTimer)
    host.readyTimer = undefined
    HOST_PROCESS.cancelIdleExit(host)
    host.workers.clear()
    dropHostJobs(host, error ?? new Error(`${serviceName} stopped`))
  },
  /** Retires an unready host, stops its child, settles workers, then closes queued ports. */
  drainPending(
    host: Host,
    serviceName: string,
    onWorker: (worker: HostedWorker) => void,
    error?: Error
  ): void {
    const workers = [...host.workers.values()]
    const queued = host.queued.splice(0)
    HOST_PROCESS.retire(host, serviceName, error)
    HOST_PROCESS.stopChild(host)
    drainWorkers(workers, queued, onWorker)
  },
  drainLocalPending(host: Host, adoptOrFail: (worker: HostedWorker) => void): void {
    const workers = [...host.workers.values()]
    host.workers.clear()
    const local: Host['queued'] = []
    for (const job of host.queued.splice(0)) {
      ;(host.remote.has(job.request.id) ? host.queued : local).push(job)
    }
    drainWorkers(workers, local, (worker) =>
      worker.terminating ? worker.finish(0) : adoptOrFail(worker)
    )
  },
  scheduleExit(host: Host, onExit: () => void): void {
    const schedule = host.detached ? scheduleDetachedHostExit : scheduleHostIdleExit
    schedule(host, onExit)
  },
  cancelIdleExit(host: Host): void {
    clearTimeout(host.idleTimer)
    host.idleTimer = undefined
    host.idleExitShortened = false
  },
  recordHeapSample(host: Host, report: UtilityWorkerHeapReport, onIdle: () => void): void {
    host.heap = report
    host.peakHeapBytes = Math.max(host.peakHeapBytes, utilityWorkerHeapTotal(report))
    if (
      host.workers.size + host.remote.size === 0 &&
      host.idleTimer !== undefined &&
      !host.idleExitShortened &&
      host.peakHeapBytes >= HOST_HIGH_MEMORY_IDLE_BYTES
    ) {
      clearTimeout(host.idleTimer)
      host.idleTimer = undefined
      scheduleHostIdleExit(host, onIdle)
    }
  },
  /** A child still launching has no PID to kill yet; kill it once it has one. */
  stopChild(host: Host): void {
    const child = host.child
    if (!child) {
      return
    }
    if (!child.kill()) {
      child.once('spawn', () => child.kill())
    }
  },
  /** Coalesce reply acks per event-loop turn on the process channel. */
  queueAck(host: Host, seq: number): void {
    if (host.retired) {
      return
    }
    host.pendingAcks.push(seq)
    if (!host.ackImmediate) {
      host.ackImmediate = setImmediate(() => HOST_PROCESS.flushAcks(host))
    }
  },
  flushAcks(host: Host): void {
    if (host.ackImmediate) {
      clearImmediate(host.ackImmediate)
      host.ackImmediate = undefined
    }
    if (!host.child || host.pendingAcks.length === 0) {
      return
    }
    const seqs = host.pendingAcks.splice(0)
    try {
      host.child.postMessage({ type: 'ack', seqs } satisfies UtilityWorkerHostRequest)
    } catch {
      // The host is exiting; its budget goes with it.
    }
  }
} as const

export const HOST_TELEMETRY = {
  slowStart(
    program: SlowProcessStartProgram,
    quitting: boolean,
    source: { readonly launchThread?: 'worker' | 'main'; readonly creationMs?: number },
    outcome: SlowProcessStartOutcome
  ): void {
    if (!quitting && source.launchThread && source.creationMs !== undefined) {
      const { launchThread: thread, creationMs: durationMs } = source
      trackSlowProcessStart({ program, thread, outcome, durationMs })
    }
  },
  unavailable(serviceName: string, host: Host, reason: string, retryMs: number | null): void {
    recordDurableCrashBreadcrumb('utility_worker_host_unavailable', {
      serviceName,
      reason,
      workers: host.workers.size + host.remote.size,
      ...Object.fromEntries(
        [...host.remote.values()].map(({ name }, i) => [`w${host.workers.size + i}_role`, name])
      ),
      retryMs
    })
  },
  startFailure(serviceName: string, host: Host, role: UtilityWorkerSpawn['name']): void {
    recordDurableCrashBreadcrumb('utility_worker_host_unavailable', {
      serviceName,
      reason: 'worker-start-failed',
      role,
      workers: host.workers.size + host.remote.size,
      retryMs: null
    })
  },
  bundleReplaced(serviceName: string, state: 'replaced' | 'unknown'): void {
    recordDurableCrashBreadcrumb('utility_worker_host_bundle_replaced', { serviceName, state })
    console.warn(`[${serviceName}] app bundle ${state}; running workers in-process until restart`)
  },
  exited(
    serviceName: string,
    host: Host,
    code: number,
    reported: readonly (HostedWorker | { id: number; name: string })[],
    exitContext?: CrashReportBreadcrumbData
  ): void {
    recordDurableCrashBreadcrumb('utility_worker_host_exited', {
      ...utilityWorkerHostExitData(serviceName, code, reported, host.heap),
      ...exitContext
    })
  },
  workerOom(
    serviceName: string,
    host: Host,
    worker: HostedWorker,
    exitContext?: CrashReportBreadcrumbData,
    code?: string
  ): void {
    recordDurableCrashBreadcrumb('worker_thread_failed', {
      ...utilityWorkerOutOfMemoryData(serviceName, worker, host.heap, code),
      ...exitContext
    })
  },
  remoteFailure(serviceName: string, role: UtilityWorkerSpawn['name'], reason: string): void {
    recordDurableCrashBreadcrumb('worker_thread_failed', {
      serviceName,
      role,
      code: reason === 'oom' ? 'ERR_WORKER_OUT_OF_MEMORY' : reason
    })
  }
} as const
