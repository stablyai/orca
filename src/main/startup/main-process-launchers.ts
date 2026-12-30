import type { ChildProcess } from 'node:child_process'
import { runProcess, setDefaultProcessLauncher } from '@orca/process-host'
import {
  DEFAULT_PROCESS_TIMEOUT_MS,
  type ProcessSpec,
  type ProcessResult
} from '@orca/process-host/process-spec'
import { setSyncSpawnBoundary } from '@orca/process-host/spawn-observer'
import {
  launchSystemTaskkill,
  setDefaultWindowsTaskkillLauncher
} from '@orca/process-host/windows-tree-kill'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { enterSyncCall, exitSyncCall } from '../diagnostics/main-sync-calls'
import {
  launchPlainProcessSpecOnPosixWorker,
  launchProcessSpecOnWindowsWorker
} from '../git/command-runner/process-capture/process-spec-worker-launch'
import { waitForSpawnWorkerReady } from '../git/command-runner/process-capture/strict-posix-worker-run'
import { runReadOnlyProbe } from '../git/command-runner/process-capture/windows-worker-probe'
import {
  workerDisabled,
  WorkerThreadChildProcess,
  isAbandonedWorkerChildError,
  canSpawnOnWorkerThread,
  isWorkerLossError,
  spawnProcessOnWorkerThread,
  queryWindowsDiscovery
} from '../worker-thread-child-process/worker-thread-child-process'
import { enableChildProcessHelper } from '../worker-thread-child-process/child-process-helper'
import type { WorkerThreadChildSpec } from '../worker-thread-child-process/worker-thread-child-process-protocol'
import { setWindowsDiscovery } from '../worker-thread-child-process/windows-discovery'
import { wrapWorkerThreadChildAsPipedChildProcess } from '../worker-thread-child-process/worker-thread-piped-child'
import { setWslListRunner } from '../wsl/execution/wsl-exe-process'
import {
  childHasExited,
  killFallbackRoot,
  canSignalNumericPid,
  liveWorkerRootPid
} from '../git/command-runner/process-capture/windows-pid-signal-admission'

const workerUnavailableError = (message: string): Error =>
  Object.assign(new Error(message), { code: 'ERR_ORCA_WORKER_UNAVAILABLE' })

async function runVersion(
  spec: ProcessSpec,
  outputCapture?: 'head' | 'tail'
): Promise<ProcessResult> {
  let terminated = false
  const reportTerminated = (): void => {
    if (!terminated) {
      terminated = true
      spec.onChildTerminated?.()
    }
  }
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
    reportTerminated()
    throw workerUnavailableError('Version worker unavailable or deadline expired')
  }
  return runProcess(
    {
      ...spec,
      timeoutMs: remaining,
      ...(spec.onChildTerminated ? { onChildTerminated: reportTerminated } : {}),
      launch: (request, capture) => {
        const launched = launchProcessSpecOnWindowsWorker(
          request,
          undefined,
          reportTerminated,
          !spec.onChildTerminated,
          capture
        )
        if (!launched) {
          reportTerminated()
          throw workerUnavailableError('Version worker unavailable')
        }
        return launched
      }
    },
    outputCapture
  )
}

async function preparePipedProbe(
  timeoutMs: number | null,
  signal?: AbortSignal
): Promise<(spec: ProcessSpec) => ChildProcess> {
  const deadline = timeoutMs === null ? null : Date.now() + timeoutMs
  const ready = await waitForSpawnWorkerReady(timeoutMs, signal)
  const remaining = deadline === null ? null : deadline - Date.now()
  if (
    workerDisabled() ||
    ready !== 'ready' ||
    signal?.aborted ||
    (remaining !== null && remaining <= 0)
  ) {
    throw workerUnavailableError('Probe worker unavailable or deadline expired')
  }
  return (spec: ProcessSpec): ChildProcess => {
    if (workerDisabled() || !canSpawnOnWorkerThread()) {
      throw workerUnavailableError('Probe worker unavailable')
    }
    return wrapWorkerThreadChildAsPipedChildProcess(
      spawnProcessOnWorkerThread({
        program: spec.program,
        args: [...(spec.args ?? [])],
        cwd: spec.cwd,
        ...(spec.env !== undefined ? { env: spec.env } : {})
      })
    )
  }
}

export function installMainProcessLaunchers(): void {
  setSyncSpawnBoundary({ enter: enterSyncCall, exit: exitSyncCall })
  if (process.platform !== 'win32') {
    if (!workerDisabled()) {
      enableChildProcessHelper()
      setDefaultProcessLauncher(launchPlainProcessSpecOnPosixWorker)
    }
    return
  }
  setWslListRunner(runReadOnlyProbe)
  // Disabled discovery reports unavailable without moving a launch back onto main.
  setWindowsDiscovery({
    abandoned: isWorkerLossError,
    runVersion,
    preparePipedProbe,
    query: queryWindowsDiscovery,
    spawnShell(spec) {
      if (workerDisabled()) {
        throw workerUnavailableError('Shell worker unavailable')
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
          typeof child.creationTimeMs === 'number' &&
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
    const launch = (treeRoot: WorkerThreadChildSpec['treeRoot']) => {
      const child = spawnProcessOnWorkerThread({
        program: windowsSystem32Binary('taskkill.exe'),
        args: ['/pid', String(pid), '/t', '/f'],
        treeRoot
      })
      child.stdin.end()
      child.discardOutput()
      return Object.assign(child, {
        fallback: () => killFallbackRoot(root, creationTimeMs == null)
      })
    }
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
