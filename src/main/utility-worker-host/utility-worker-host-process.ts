import { utilityProcess, type MessagePortMain, type UtilityProcess } from 'electron'
import type { CrashReportBreadcrumbData } from '#shared/crash-reporting/crash-reporting'
import {
  bunAotRuntimeProvenReady,
  resolveReadyDesktopBunAotRuntimePath
} from '#shared/runtime/desktop-bun-aot-runtime'
import { launchRuntimeIpcHost, type RuntimeIpcLauncher } from '../backend-desktop/runtime-ipc-host'
import { withInheritedWorkerCompileCacheEnv } from '../worker-threads/worker-compile-cache-env'
import type { HostedWorker } from './hosted-worker'
import {
  utilityWorkerHeapTotal,
  type UtilityWorkerHeapReport,
  type UtilityWorkerSpawn,
  type UtilityWorkerHostRequest
} from './utility-worker-host-protocol'

export type UtilityWorkerHostChild = UtilityProcess & {
  readonly launchThread?: 'worker' | 'main'
  readonly creationMs?: number
}

/** One utility process a UtilityWorkerHost started, and the workers it holds. */
export type Host = {
  child: UtilityWorkerHostChild
  ready: boolean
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

export type UtilityWorkerHostLauncher = RuntimeIpcLauncher & {
  /** Its owner closes workers on an outdated host as they go idle, so two hosts overlap briefly. */
  replacesBusyHost?: true
}

/** Started on Electron before macOS had scanned Bun. */
const startedWithoutBun = new WeakSet<UtilityWorkerHostChild>()

export const hostOutdated = (host: Host): boolean =>
  !host.retired && startedWithoutBun.has(host.child) && bunAotRuntimeProvenReady()

/** True once new work should start a host on Bun; this one's live workers finish where they are. */
export function leaveOutdatedHost(
  host: Host,
  { replacesBusyHost }: UtilityWorkerHostLauncher,
  onExit: () => void
): boolean {
  const busy = host.remote.size > 0 || host.workers.values().some((worker) => !worker.terminating)
  if (!host.ready || !hostOutdated(host) || (busy && !replacesBusyHost)) {
    return false
  }
  host.detached = true
  cancelHostIdleExit(host)
  scheduleDetachedHostExit(host, onExit)
  return true
}

export function dispatchHostSpawn(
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

export function dropHostJobs(host: Host, error: Error): void {
  for (const { fail } of host.remote.values()) {
    fail(error)
  }
  host.remote.clear()
  for (const { port } of host.queued.splice(0)) {
    port.close()
  }
}

export function scheduleHostExit(host: Host, onExit: () => void): void {
  const schedule = host.detached ? scheduleDetachedHostExit : scheduleHostIdleExit
  schedule(host, onExit)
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

export function cancelHostIdleExit(host: Host): void {
  clearTimeout(host.idleTimer)
  host.idleTimer = undefined
  host.idleExitShortened = false
}

export function recordHostHeapSample(
  host: Host,
  report: UtilityWorkerHeapReport,
  onIdle: () => void
): void {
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
}

export function spawnUtilityWorkerHostProcess(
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
}

/** A child still launching has no PID to kill yet; kill it once it has one. */
export function stopChild(host: Host): void {
  if (!host.child.kill()) {
    host.child.once('spawn', () => host.child.kill())
  }
}

/** Coalesce reply acks per event-loop turn on the process channel. */
export function queueHostAck(host: Host, seq: number): void {
  if (host.retired) {
    return
  }
  host.pendingAcks.push(seq)
  if (!host.ackImmediate) {
    host.ackImmediate = setImmediate(() => flushHostAcks(host))
  }
}

export function flushHostAcks(host: Host): void {
  if (host.ackImmediate) {
    clearImmediate(host.ackImmediate)
    host.ackImmediate = undefined
  }
  if (host.pendingAcks.length === 0) {
    return
  }
  const seqs = host.pendingAcks.splice(0)
  try {
    host.child.postMessage({ type: 'ack', seqs } satisfies UtilityWorkerHostRequest)
  } catch {
    // The host is exiting; its budget goes with it.
  }
}
