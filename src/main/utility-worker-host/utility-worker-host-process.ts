import { utilityProcess, type MessagePortMain, type UtilityProcess } from 'electron'
import type { CrashReportBreadcrumbData } from '#shared/crash-reporting/crash-reporting'
import { resolveReadyDesktopBunAotRuntimePath } from '#shared/runtime/desktop-bun-aot-runtime'
import { launchRuntimeIpcHost } from '../backend-desktop/runtime-ipc-host'
import { withInheritedWorkerCompileCacheEnv } from '../worker-threads/worker-compile-cache-env'
import type { HostedWorker } from './hosted-worker'
import {
  utilityWorkerHeapTotal,
  type UtilityWorkerHeapReport,
  type UtilityWorkerHostRequest
} from './utility-worker-host-protocol'

/** One utility process a UtilityWorkerHost started, and the workers it holds. */
export type Host = {
  child: UtilityProcess & { readonly launchPending?: boolean }
  ready: boolean
  queued: { request: Extract<UtilityWorkerHostRequest, { type: 'spawn' }>; port: MessagePortMain }[]
  workers: Map<number, HostedWorker>
  readyTimer?: ReturnType<typeof setTimeout>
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
}

const HOST_IDLE_EXIT_MS = 30_000
const HOST_HIGH_MEMORY_IDLE_BYTES = 128 * 2 ** 20
const HOST_HIGH_MEMORY_IDLE_EXIT_MS = 2_000

/** Exits bloated idle hosts quickly so burst allocator pages return to the OS. */
export function scheduleHostIdleExit(host: Host, onIdle: () => void): void {
  if (host.retired || host.workers.size > 0 || host.idleTimer) {
    return
  }
  const highMemory = host.peakHeapBytes >= HOST_HIGH_MEMORY_IDLE_BYTES
  host.idleExitShortened = highMemory
  host.idleTimer = setTimeout(
    () => {
      if (!host.retired && host.workers.size === 0) {
        onIdle()
      }
    },
    highMemory ? HOST_HIGH_MEMORY_IDLE_EXIT_MS : HOST_IDLE_EXIT_MS
  )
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
    host.workers.size === 0 &&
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
  entryPath: string
): Host['child'] {
  const desktopAotRuntime = resolveReadyDesktopBunAotRuntimePath()
  if (desktopAotRuntime) {
    const bridge = launchRuntimeIpcHost(desktopAotRuntime, 'utility-worker-host-entry')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createBackendParentIpcBridge implements every UtilityProcess method and event consumed by UtilityWorkerHost.
    return bridge as unknown as Host['child']
  }
  return utilityProcess.fork(entryPath, [], {
    serviceName,
    // Thin IPC relay host (worker_threads inside already cap young-gen at 4 MB); Electron utilityProcess requires --js-flags.
    execArgv: ['--js-flags=--max-semi-space-size=4'],
    ...withInheritedWorkerCompileCacheEnv(),
    stdio: ['ignore', 'ignore', 'pipe']
  })
}

// The old synchronous launch returned before the four-second handshake budget started.
// Bound the separate macOS launch phase even if the worker never reports a PID.
const HOST_LAUNCH_TIMEOUT_MS = 30_000
const HOST_READY_TIMEOUT_MS = 4_000

export function watchHostStartup(
  host: Host,
  onTimeout: (reason: 'launch-timeout' | 'ready-timeout') => void
): void {
  const waitForReady = (): void => {
    clearTimeout(host.readyTimer)
    if (!host.retired && !host.ready) {
      host.readyTimer = setTimeout(() => onTimeout('ready-timeout'), HOST_READY_TIMEOUT_MS)
    }
  }
  if (host.child.launchPending) {
    host.readyTimer = setTimeout(() => onTimeout('launch-timeout'), HOST_LAUNCH_TIMEOUT_MS)
    host.child.once('spawn', waitForReady)
  } else {
    waitForReady()
  }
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
