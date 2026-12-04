import type { MessagePortMain, UtilityProcess } from 'electron'
import type { CrashReportBreadcrumbData } from '../../shared/crash-reporting/crash-reporting'
import type { HostedWorker } from './hosted-worker'
import type {
  UtilityWorkerHeapReport,
  UtilityWorkerHostRequest
} from './utility-worker-host-protocol'

/** One utility process a UtilityWorkerHost started, and the workers it holds. */
export type Host = {
  child: UtilityProcess
  ready: boolean
  queued: { request: Extract<UtilityWorkerHostRequest, { type: 'spawn' }>; port: MessagePortMain }[]
  workers: Map<number, HostedWorker>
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
}

export function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

/** A child still launching has no PID to kill yet; kill it once it has one. */
export function stopChild(host: Host): void {
  if (!host.child.kill()) {
    host.child.once('spawn', () => host.child.kill())
  }
}

/** Kill a dedicated single-worker utility process when retirement stalls, finishing only on OS exit. */
export function stopStalledSoleWorkerHost(
  host: Host,
  worker: HostedWorker,
  retireHost: (host: Host) => void
): void {
  if (host.retired || host.workers.size !== 1 || host.workers.get(worker.id) !== worker) {
    return
  }
  retireHost(host)
  host.child.once('exit', (code) => worker.finish(code || 1))
  stopChild(host)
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
