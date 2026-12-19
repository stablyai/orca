import type { ChildProcess } from 'node:child_process'
import type { runProcess } from '@orca/process-host'
import type { ProcessSpec } from '@orca/process-host/process-spec'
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
  preparePipedProbe: (
    timeoutMs: number | null,
    signal?: AbortSignal
  ) => Promise<(spec: ProcessSpec) => ChildProcess>
  spawnShell: (spec: WorkerThreadChildSpec) => WorkerThreadChildProcess
  query: (query: DiscoveryQuery, signal?: AbortSignal) => Promise<DiscoveryResult>
}

export let windowsDiscovery: WindowsDiscovery | undefined

export function setWindowsDiscovery(discovery?: WindowsDiscovery): void {
  windowsDiscovery = discovery
}

// A probe may wait for selection, never for hydration (which itself runs a probe).
export let shellSelectionGeneration = 0
let pending: Promise<boolean> | undefined
let selection: AbortController | undefined
let retry: (() => Promise<boolean>) | undefined

export function publishShellConfiguration(
  select: (signal: AbortSignal) => Promise<boolean>
): Promise<boolean> {
  shellSelectionGeneration++
  selection?.abort()
  retry = undefined
  selection = new AbortController()
  const current = select(selection.signal).then((ok) => {
    if (pending !== current) {
      return true
    }
    pending = undefined
    selection = undefined
    if (!ok) {
      retry = () => publishShellConfiguration(select)
    }
    return ok
  })
  pending = current
  return current
}

export function pendingShellConfiguration(): Promise<boolean> | undefined {
  return pending ?? retry?.()
}
