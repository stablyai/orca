import { spawnProcess } from '@orca/process-host'
import { dirname } from 'node:path'
import process from 'node:process'
import { utilityProcess, type MessagePortMain, type UtilityProcess } from 'electron'
import type { CrashReportBreadcrumbData } from '#shared/crash-reporting/crash-reporting'
import {
  desktopAppResourcesPathEnv,
  resolveReadyDesktopBunAotRuntimePath
} from '#shared/runtime/desktop-bun-aot-runtime'
import { deleteEnvKeys } from '#shared/runtime/install-sibling-require'
import { buildOrcaInternalChildArgs } from '#shared/runtime/orcad-internal-child'
import { createBackendParentIpcBridge } from '../backend/backend-ipc-port'
import { withInheritedWorkerCompileCacheEnv } from '../worker-threads/worker-compile-cache-env'
import type { HostedWorker } from './hosted-worker'
import {
  utilityWorkerHeapTotal,
  type UtilityWorkerHeapReport,
  type UtilityWorkerSpawn,
  type UtilityWorkerHostRequest
} from './utility-worker-host-protocol'

/** One utility process a UtilityWorkerHost started, and the workers it holds. */
export type Host = {
  child?: UtilityProcess
  ready: boolean
  verifyingReady?: boolean
  queued: { request: Extract<UtilityWorkerHostRequest, { type: 'spawn' }>; port: MessagePortMain }[]
  workers: Map<number, HostedWorker>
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
  readyTimer: ReturnType<typeof setTimeout>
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

const HOST_IDLE_EXIT_MS = 30_000
const HOST_HIGH_MEMORY_IDLE_BYTES = 128 * 2 ** 20
const HOST_HIGH_MEMORY_IDLE_EXIT_MS = 2_000
const DETACHED_HOST_EXIT_MS = 2_000

/** Exits bloated idle hosts quickly so burst allocator pages return to the OS. */
export function scheduleHostIdleExit(host: Host, onIdle: () => void): void {
  if (host.retired || host.workers.size + host.remote.size > 0 || host.idleTimer) {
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
export function scheduleDetachedHostExit(host: Host, onExit: () => void): void {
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
  entryPath: string
): UtilityProcess {
  const desktopAotRuntime = resolveReadyDesktopBunAotRuntimePath()
  if (desktopAotRuntime) {
    const env = {
      ...process.env,
      ...withInheritedWorkerCompileCacheEnv().env,
      ...desktopAppResourcesPathEnv()
    }
    deleteEnvKeys(env, ['BUN_OPTIONS', 'BUN_BE_BUN'])
    env.BUN_OPTIONS = '--smol'
    const bridge = createBackendParentIpcBridge(
      spawnProcess({
        program: desktopAotRuntime,
        args: buildOrcaInternalChildArgs('utility-worker-host-entry'),
        cwd: dirname(desktopAotRuntime),
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        env
      })
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createBackendParentIpcBridge implements every UtilityProcess method and event consumed by UtilityWorkerHost.
    return bridge as unknown as UtilityProcess
  }
  return utilityProcess.fork(entryPath, [], {
    serviceName,
    // Thin IPC relay host (worker_threads inside already cap young-gen at 4 MB); Electron utilityProcess requires --js-flags.
    execArgv: ['--js-flags=--max-semi-space-size=4'],
    ...withInheritedWorkerCompileCacheEnv(),
    stdio: ['ignore', 'ignore', 'pipe']
  })
}

/** A child still launching has no PID to kill yet; kill it once it has one. */
export function stopChild(host: Host): void {
  if (host.child && !host.child.kill()) {
    host.child.once('spawn', () => host.child?.kill())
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
  if (host.pendingAcks.length === 0 || !host.child) {
    return
  }
  const seqs = host.pendingAcks.splice(0)
  try {
    host.child.postMessage({ type: 'ack', seqs } satisfies UtilityWorkerHostRequest)
  } catch {
    // The host is exiting; its budget goes with it.
  }
}
