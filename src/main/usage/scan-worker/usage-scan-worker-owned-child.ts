import { parentPort } from 'node:worker_threads'
import type { UsageScanWorkerOwnedChild } from './usage-scan-worker-protocol'

/** Worker termination stops this thread's timers, so a helper blocked in sync I/O needs its owner to kill it. */
export function reportUsageScanWorkerChild(pid: number | undefined, owned: boolean): void {
  if (pid === undefined || !parentPort) {
    return
  }
  const message: UsageScanWorkerOwnedChild = { ownedChildPid: pid, owned }
  parentPort.postMessage(message)
}
