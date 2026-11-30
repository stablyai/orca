import { MessageChannelMain, type MessagePortMain, type UtilityProcess } from 'electron'
import type { CrashReportBreadcrumbData } from '../../shared/crash-reporting/crash-reporting'
import { HostedWorker } from './hosted-worker'
import type {
  HostedWorkerThread,
  UtilityWorkerHeapReport,
  UtilityWorkerHostRequest
} from './utility-worker-host-protocol'

/** One utility process a UtilityWorkerHost started, and the workers it holds. */
export type Host = {
  child: UtilityProcess
  ready: boolean
  queued: {
    request: Extract<UtilityWorkerHostRequest, { type: 'spawn' | 'connect-port' }>
    port: MessagePortMain
  }[]
  workers: Map<number, HostedWorker>
  readyTimer: ReturnType<typeof setTimeout>
  idleTimer?: ReturnType<typeof setTimeout>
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

/** Connects a direct MessagePort to a hosted worker inside the utility process. */
export function connectHostDirectPort(
  host: Host | undefined,
  worker: HostedWorkerThread
): MessagePortMain | null {
  if (
    !host ||
    host.retired ||
    !(worker instanceof HostedWorker) ||
    worker.threadId !== null ||
    host.workers.get(worker.id) !== worker
  ) {
    return null
  }
  const { port1, port2 } = new MessageChannelMain()
  const request: Extract<UtilityWorkerHostRequest, { type: 'connect-port' }> = {
    type: 'connect-port',
    id: worker.id
  }
  if (host.ready) {
    try {
      host.child.postMessage(request, [port1])
    } catch {
      port1.close()
      port2.close()
      return null
    }
  } else {
    host.queued.push({ request, port: port1 })
  }
  return port2
}

/** Closes queued ports and clears timers when retiring a utility host instance. */
export function clearHostState(host: Host): void {
  host.retired = true
  clearTimeout(host.readyTimer)
  clearTimeout(host.idleTimer)
  host.workers.clear()
  for (const { port } of host.queued.splice(0)) {
    port.close()
  }
}

/** Sends spawns and direct-port attachments queued while the host was starting. */
export function flushHostQueue(host: Host): void {
  for (const { request, port } of host.queued.splice(0)) {
    try {
      host.child.postMessage(request, [port])
    } catch (error) {
      port.close()
      if (request.type === 'spawn') {
        host.workers.get(request.id)?.fail(asError(error), 1)
      }
    }
  }
}
