import type { ProcessSpec } from '@orca/process-host/process-spec'
import { setPosixProcessTableReader } from '@orca/process-host/process-tree-termination'
import {
  createSettleNotifier,
  DEADLINE_PASSED,
  monotonicNow
} from '../../../shared/concurrency/deadline-settle-notifier'
import { unrefTimer } from '../../../shared/timers/unref-timer'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { launchPlainProcessSpecOnPosixWorker } from '../../git/command-runner/process-capture/process-spec-worker-launch'
import {
  IDLE_TEARDOWN_MS,
  whenSpawnWorkerReady,
  workerDisabled,
  WorkerThreadChildProcessHost
} from '../../worker-thread-child-process/worker-thread-child-process'
import { createChildProcessWorker } from '../../worker-thread-child-process/child-process-worker-factory'
import { installMainProcessTreeKillGate } from './own-chromium-tree-kill-guard'
import { readTerminalPs } from './terminal-process-rows'

type ProbeThread = ReturnType<typeof createChildProcessWorker>

// The shared launcher may itself be blocked. This thread only ever owns one ps.
function createProbeLauncher(): (deadline: number) => Promise<ProcessSpec['launch'] | null> {
  let host: WorkerThreadChildProcessHost | null = new WorkerThreadChildProcessHost(start)
  let thread: ProbeThread | undefined
  let waitReady:
    | ReturnType<typeof createSettleNotifier<WorkerThreadChildProcessHost | null>>
    | undefined
  let active:
    | { wait: ReturnType<typeof createSettleNotifier<void>>; finish: () => void }
    | undefined
  let retryAfter = 0

  function retireIfStuck(worker: ProbeThread): () => void {
    const timer = setTimeout(() => {
      host = null
      void worker.terminate().catch(() => {})
    }, IDLE_TEARDOWN_MS)
    unrefTimer(timer)
    return () => clearTimeout(timer)
  }

  function start(): ProbeThread {
    thread = createChildProcessWorker()
    const cancel = retireIfStuck(thread)
    thread.once('message', cancel)
    thread.once('exit', () => {
      cancel()
      active?.finish()
      thread = undefined
      host = new WorkerThreadChildProcessHost(start)
    })
    return thread
  }

  async function readyHost(deadline: number): Promise<WorkerThreadChildProcessHost | null> {
    // Retry a pre-ready exit once. An unloadable entry must not spin up workers on every poll.
    for (let attempt = 0; attempt < 2 && host; attempt++) {
      const current = host
      if (await whenSpawnWorkerReady(current)) {
        return current
      }
      if (host === current || monotonicNow() >= deadline) {
        break
      }
    }
    retryAfter = deadline
    return null
  }

  return async (deadline) => {
    if (workerDisabled()) {
      return undefined
    }
    // A caller timing out doesn't mean its launch or cancellation has reached the worker.
    if (active && (await active.wait(deadline)) === DEADLINE_PASSED) {
      return null
    }
    if (!host || monotonicNow() < retryAfter || monotonicNow() >= deadline) {
      return null
    }
    waitReady ??= createSettleNotifier(
      readyHost(deadline).finally(() => {
        waitReady = undefined
      })
    )
    const ready = await waitReady(deadline)
    if (ready === DEADLINE_PASSED || !ready.ok || !ready.value) {
      return null
    }
    return (spec, capture) => {
      const launched =
        host === ready.value && host && thread && !active
          ? launchPlainProcessSpecOnPosixWorker(spec, capture, host)
          : null
      if (!launched || !thread) {
        // Returning null would authorize runProcess to spawn on main.
        throw new Error('Process group probe worker unavailable')
      }
      const cancel = retireIfStuck(thread)
      const closed = Promise.withResolvers<void>()
      // A pipe error may reject runProcess before the child has actually gone.
      const finish = (): void => {
        cancel()
        active = undefined
        closed.resolve()
      }
      active = { wait: createSettleNotifier(closed.promise), finish }
      launched.child.once('close', finish)
      return launched
    }
  }
}

export function installMainProcessTreeHooks(): void {
  installMainProcessTreeKillGate()
  if (process.platform !== 'darwin') {
    return
  }
  // A direct ps spawn after SIGKILL can block the main thread under memory pressure.
  const prepareLaunch = createProbeLauncher()
  setPosixProcessTableReader((args, timeoutMs, maxOutputBytes) =>
    withTimeout(
      readTerminalPs(args, timeoutMs, {
        deadline: monotonicNow() + timeoutMs,
        maxOutputBytes,
        prepareLaunch
      }),
      timeoutMs,
      null
    )
  )
}
