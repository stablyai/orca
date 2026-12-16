import { runProcess, setDefaultProcessLauncher } from '@orca/process-host'
import {
  DEFAULT_PROCESS_TIMEOUT_MS,
  type ProcessSpec,
  type ProcessResult
} from '@orca/process-host/process-spec'
import { setSyncSpawnBoundary } from '@orca/process-host/spawn-observer'
import { setDefaultWindowsTaskkillLauncher } from '@orca/process-host/windows-tree-kill'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { enterSyncCall, exitSyncCall } from '../diagnostics/main-sync-calls'
import {
  launchPlainProcessSpecOnPosixWorker,
  launchProcessSpecOnWindowsWorker
} from '../git/command-runner/process-capture/process-spec-worker-launch'
import { waitForSpawnWorkerReady } from '../git/command-runner/process-capture/strict-posix-worker-run'
import {
  WorkerThreadChildProcess,
  isAbandonedWorkerChildError,
  canSpawnOnWorkerThread,
  spawnProcessOnWorkerThread,
  queryWindowsDiscovery
} from '../worker-thread-child-process/worker-thread-child-process'
import { setWindowsDiscovery } from '../worker-thread-child-process/windows-discovery'
import {
  childHasExited,
  killFallbackRoot,
  canSignalNumericPid,
  liveWorkerRootPid
} from '../git/command-runner/process-capture/windows-pid-signal-admission'

async function runVersion(spec: ProcessSpec): Promise<ProcessResult> {
  const timeout = spec.timeoutMs === undefined ? DEFAULT_PROCESS_TIMEOUT_MS : spec.timeoutMs
  const deadline = timeout === null ? null : Date.now() + timeout
  const ready = await waitForSpawnWorkerReady(timeout, spec.signal)
  const remaining = deadline === null ? null : deadline - Date.now()
  if (
    process.env.ORCA_CHILD_PROCESS_WORKER_DISABLED === '1' ||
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

export function installMainProcessLaunchers(): void {
  setSyncSpawnBoundary({ enter: enterSyncCall, exit: exitSyncCall })
  if (process.platform !== 'win32') {
    if (process.env.ORCA_CHILD_PROCESS_WORKER_DISABLED !== '1') {
      setDefaultProcessLauncher(launchPlainProcessSpecOnPosixWorker)
    }
    return
  }
  // Disabled discovery reports unavailable without moving a launch back onto main.
  setWindowsDiscovery({
    abandoned: (error) =>
      isAbandonedWorkerChildError(error) ||
      (error instanceof Error && 'code' in error && error.code === 'ERR_ORCA_WORKER_UNAVAILABLE'),
    runVersion,
    query: queryWindowsDiscovery,
    spawnShell(spec) {
      if (process.env.ORCA_CHILD_PROCESS_WORKER_DISABLED === '1' || !canSpawnOnWorkerThread()) {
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
  setDefaultWindowsTaskkillLauncher((pid, root) => {
    const handle: unknown = root
    const owned = handle instanceof WorkerThreadChildProcess ? handle : undefined
    if (childHasExited(root)) {
      throw new Error('Tree root already exited')
    }
    // A native child still holds its PID at admission. Reject any process born since then.
    const creationTimeMs = owned?.creationTimeMs
    const target = { pid, creationTimeMs, createdBefore: owned ? undefined : Date.now() }
    const launch = (id?: number) => {
      const child = spawnProcessOnWorkerThread({
        program: windowsSystem32Binary('taskkill.exe'),
        args: ['/pid', String(pid), '/t', '/f'],
        treeRoot: { ...target, id }
      })
      child.stdin.end()
      child.discardOutput()
      return Object.assign(child, {
        fallback: () => killFallbackRoot(root, creationTimeMs == null)
      })
    }
    const first = launch(owned?.id)
    return Object.assign(first, {
      recover(error: unknown) {
        if (
          !first.pid &&
          isAbandonedWorkerChildError(error) &&
          creationTimeMs != null &&
          liveWorkerRootPid(owned) === pid &&
          canSignalNumericPid(target)
        ) {
          return launch()
        }
        return undefined
      }
    })
  })
}
