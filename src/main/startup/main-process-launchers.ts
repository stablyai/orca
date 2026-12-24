import { runProcess, setDefaultProcessLauncher } from '@orca/process-host'
import {
  DEFAULT_PROCESS_TIMEOUT_MS,
  type ProcessSpec,
  type ProcessResult
} from '@orca/process-host/process-spec'
import { setSyncSpawnBoundary } from '@orca/process-host/spawn-observer'
import {
  launchSystemTaskkill,
  setDefaultWindowsTaskkillLauncher,
  WINDOWS_TASKKILL_DEADLINE_MS
} from '@orca/process-host/windows-tree-kill'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { setTaskkillWorker } from '../pty/process-retirement/windows-process-tree-kill'
import { isHostStoppingOrShuttingDown } from './quit/host-shutdown-state'
import { enterSyncCall, exitSyncCall } from '../diagnostics/main-sync-calls'
import {
  launchPlainProcessSpecOnPosixWorker,
  launchProcessSpecOnWindowsWorker
} from '../git/command-runner/process-capture/process-spec-worker-launch'
import { waitForSpawnWorkerReady } from '../git/command-runner/process-capture/strict-posix-worker-run'
import {
  workerDisabled,
  WorkerThreadChildProcess,
  WorkerThreadChildProcessHost,
  isAbandonedWorkerChildError,
  spawnProcessOnWorkerThread,
  queryWindowsDiscovery
} from '../worker-thread-child-process/worker-thread-child-process'
import type { WorkerThreadChildSpec } from '../worker-thread-child-process/worker-thread-child-process-protocol'
import { setWindowsDiscovery } from '../worker-thread-child-process/windows-discovery'
import {
  childHasExited,
  killFallbackRoot,
  canSignalNumericPid,
  liveWorkerRootPid
} from '../git/command-runner/process-capture/windows-pid-signal-admission'

// Date.now() can trail kernel creation times by one 15.6 ms clock tick.
const WINDOWS_CLOCK_LAG_MS = 16

async function runVersion(spec: ProcessSpec): Promise<ProcessResult> {
  const timeout = spec.timeoutMs === undefined ? DEFAULT_PROCESS_TIMEOUT_MS : spec.timeoutMs
  const deadline = timeout === null ? null : Date.now() + timeout
  const ready = await waitForSpawnWorkerReady(timeout, spec.signal)
  const remaining = deadline === null ? null : deadline - Date.now()
  if (
    workerDisabled() ||
    ready !== 'ready' ||
    spec.signal?.aborted ||
    (remaining !== null && remaining <= 0)
  ) {
    throw new Error('Version worker unavailable or deadline expired')
  }
  return runProcess({
    ...spec,
    timeoutMs: remaining,
    launch: (request, capture) => {
      const launched = launchProcessSpecOnWindowsWorker(request, undefined, () => {}, true, capture)
      if (!launched) {
        throw new Error('Version worker unavailable')
      }
      return launched
    }
  })
}

function isWorkerLossError(error: unknown): boolean {
  return (
    isAbandonedWorkerChildError(error) ||
    (error instanceof Error && 'code' in error && error.code === 'ERR_ORCA_WORKER_UNAVAILABLE')
  )
}

function launchTaskkill(
  treeRoot: NonNullable<WorkerThreadChildSpec['treeRoot']>,
  host?: WorkerThreadChildProcessHost
) {
  const child = spawnProcessOnWorkerThread(
    {
      program: windowsSystem32Binary('taskkill.exe'),
      args: ['/pid', String(treeRoot.pid), '/t', '/f'],
      treeRoot
    },
    host
  )
  child.stdin.end()
  child.discardOutput()
  return child
}

function waitForTaskkill(
  child: WorkerThreadChildProcess,
  timeoutMs: number
): Promise<number | null | 'unavailable'> {
  return new Promise((resolve) => {
    function abandon(): void {
      child.off('spawn', onSpawn)
      // The worker withdraws a queued launch or stops an already started taskkill.
      child.kill()
      resolve(null)
    }
    function onSpawn(): void {
      clearTimeout(timer)
      timer = setTimeout(abandon, timeoutMs).unref()
    }
    let timer = setTimeout(abandon, WINDOWS_TASKKILL_DEADLINE_MS).unref()
    child.once('spawn', onSpawn)
    child.once('close', (code) => {
      clearTimeout(timer)
      resolve(code)
    })
    child.once('error', (error) => {
      clearTimeout(timer)
      resolve(!child.pid && isWorkerLossError(error) ? 'unavailable' : null)
    })
  })
}

export async function prepareWindowsTreeStops(): Promise<void> {
  if (process.platform !== 'win32' || workerDisabled()) {
    return
  }
  // Keep the native path unless the worker can identify a process before a queued stop.
  const probe = await queryWindowsDiscovery({ kind: 'identity', pid: process.pid }).catch(
    () => null
  )
  if (probe?.kind !== 'identity' || probe.born === null) {
    return
  }
  // A blocked Git launch must not hold up Stop, or vice versa.
  const stops = new WorkerThreadChildProcessHost()
  setTaskkillWorker(async (pid, native, timeoutMs) => {
    // At quit the process can exit before the worker creates taskkill, stranding the tree.
    if (isHostStoppingOrShuttingDown() || !stops.available()) {
      return native()
    }
    const target = { pid, createdBefore: Date.now() + WINDOWS_CLOCK_LAG_MS }
    const code = await waitForTaskkill(launchTaskkill(target, stops), timeoutMs)
    // A lost worker posts a pid for every process it created, so this launch never ran; keep its cutoff.
    if (code !== 'unavailable') {
      return code
    }
    const retry = await waitForTaskkill(launchTaskkill(target), timeoutMs)
    return retry === 'unavailable' ? null : retry
  })
}

export function installMainProcessLaunchers(): void {
  setSyncSpawnBoundary({ enter: enterSyncCall, exit: exitSyncCall })
  if (process.platform !== 'win32') {
    if (!workerDisabled()) {
      setDefaultProcessLauncher(launchPlainProcessSpecOnPosixWorker)
    }
    return
  }
  // Disabled discovery reports unavailable without moving a launch back onto main.
  setWindowsDiscovery({
    abandoned: isWorkerLossError,
    runVersion,
    query: queryWindowsDiscovery,
    spawnShell(spec) {
      if (workerDisabled()) {
        throw new Error('Shell worker unavailable')
      }
      const child = spawnProcessOnWorkerThread(spec)
      child.stdin.on('error', () => {})
      child.stdin.end()
      child.discardOutput('stderr')
      // On owner exit the worker may never service another message.
      const endRoot = (): void => {
        const pid = liveWorkerRootPid(child)
        if (
          pid &&
          canSignalNumericPid({ pid, creationTimeMs: child.creationTimeMs }, 'shell-probe-exit')
        ) {
          try {
            process.kill(pid, 'SIGKILL')
          } catch {
            /* already gone */
          }
        }
      }
      const release = (): void => {
        process.off('exit', endRoot)
      }
      process.once('exit', endRoot)
      child.once('exit', release)
      child.once('close', release)
      child.on('error', (error) => {
        if (isAbandonedWorkerChildError(error)) {
          release()
          endRoot()
        }
      })
      return child
    }
  })
  if (workerDisabled()) {
    setDefaultWindowsTaskkillLauncher(null)
    return
  }
  setDefaultWindowsTaskkillLauncher((pid, root) => {
    const handle: unknown = root
    const owned = handle instanceof WorkerThreadChildProcess ? handle : undefined
    if (childHasExited(root)) {
      throw new Error('Tree root already exited')
    }
    // A native child still holds its PID at admission. Reject any process born since then.
    const creationTimeMs = owned?.creationTimeMs
    const createdBefore = owned ? undefined : Date.now()
    const launch = (treeRoot: NonNullable<WorkerThreadChildSpec['treeRoot']>) =>
      Object.assign(launchTaskkill(treeRoot), {
        fallback: () => killFallbackRoot(root, creationTimeMs == null)
      })
    const first = launch({ pid, id: owned?.id, creationTimeMs, createdBefore })
    return Object.assign(first, {
      async recover(error: unknown) {
        const workerLost = owned ? isAbandonedWorkerChildError(error) : isWorkerLossError(error)
        if (first.pid || !workerLost || childHasExited(root)) {
          return
        }
        let born = creationTimeMs
        if (createdBefore !== undefined && root.pid === pid) {
          const result = await queryWindowsDiscovery({ kind: 'identity', pid }).catch(() => null)
          if (!result) {
            // No worker can run taskkill; start it here while the live native handle still pins the PID.
            return () =>
              !childHasExited(root) && canSignalNumericPid({ pid })
                ? launchSystemTaskkill(pid, root)
                : undefined
          }
          if (result.kind !== 'identity' || result.born === null || result.born >= createdBefore) {
            return
          }
          born = result.born
        }
        const target = { pid, creationTimeMs: born }
        return () => {
          const live = owned
            ? liveWorkerRootPid(owned) === pid
            : root.pid === pid && !childHasExited(root)
          return live && born != null && canSignalNumericPid(target) ? launch(target) : undefined
        }
      }
    })
  })
}
