import type { runProcess } from '@orca/process-host'
import type { WorkerThreadChildProcess } from './worker-thread-child-stdin'
import type {
  WorkerThreadChildSpec,
  DiscoveryQuery,
  DiscoveryResult
} from './worker-thread-child-process-protocol'

// Installed only by Windows Electron main. Standalone hosts and the worker execute locally.
type WindowsDiscovery = {
  abandoned: (error: unknown) => boolean
  runVersion: typeof runProcess
  spawnShell: (spec: WorkerThreadChildSpec) => WorkerThreadChildProcess
  query: (query: DiscoveryQuery) => Promise<DiscoveryResult>
}

export let windowsDiscovery: WindowsDiscovery | undefined

export function setWindowsDiscovery(discovery?: WindowsDiscovery): void {
  windowsDiscovery = discovery
}
