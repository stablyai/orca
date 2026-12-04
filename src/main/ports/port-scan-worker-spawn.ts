import type { HostedWorkerThread } from '../utility-worker-host/utility-worker-host-protocol'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'

export type PortScanWorkerSpawner = (filename: string) => HostedWorkerThread

let spawnWorker: PortScanWorkerSpawner = (filename) =>
  spawnWorkerThread(filename, { name: 'orca-port-scan' })

/** Electron main hosts port scanning in a utility process; orcad and tests keep a worker thread. */
export function setPortScanWorkerSpawner(spawner: PortScanWorkerSpawner): void {
  spawnWorker = spawner
}

export function spawnPortScanWorker(filename: string): HostedWorkerThread {
  return spawnWorker(filename)
}
