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
  isAbandonedWorkerChildError,
  canSpawnOnWorkerThread,
  spawnProcessOnWorkerThread,
  queryWindowsDiscovery
} from '../worker-thread-child-process/worker-thread-child-process'
import { setWindowsDiscovery } from '../worker-thread-child-process/windows-discovery'
import {
  canSignalNumericPid,
  liveWorkerRootPid
} from '../git/command-runner/process-capture/windows-pid-signal-admission'

async function runVersion(spec: ProcessSpec): Promise<ProcessResult> {
  const timeout = spec.timeoutMs === undefined ? DEFAULT_PROCESS_TIMEOUT_MS : spec.timeoutMs
  const deadline = timeout === null ? null : Date.now() + timeout
  const ready = await waitForSpawnWorkerReady(timeout, spec.signal)
  const remaining = deadline === null ? null : deadline - Date.now()
  if (ready !== 'ready' || spec.signal?.aborted || (remaining !== null && remaining <= 0)) {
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
  setWindowsDiscovery({
    abandoned: (error) =>
      isAbandonedWorkerChildError(error) ||
      (error instanceof Error && 'code' in error && error.code === 'ERR_ORCA_WORKER_UNAVAILABLE'),
    runVersion,
    query: queryWindowsDiscovery,
    spawnShell(spec) {
      if (!canSpawnOnWorkerThread()) {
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
  if (process.env.ORCA_CHILD_PROCESS_WORKER_DISABLED !== '1') {
    setDefaultWindowsTaskkillLauncher((pid) => {
      const child = spawnProcessOnWorkerThread({
        program: windowsSystem32Binary('taskkill.exe'),
        args: ['/pid', String(pid), '/t', '/f']
      })
      child.stdin.on('error', () => {})
      child.stdin.end()
      child.discardOutput()
      return child
    })
  }
}
