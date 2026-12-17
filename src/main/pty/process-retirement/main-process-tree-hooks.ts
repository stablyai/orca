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
  WorkerThreadChildProcessHost
} from '../../worker-thread-child-process/worker-thread-child-process'
import { createChildProcessWorker } from '../../worker-thread-child-process/child-process-worker-factory'
import { installMainProcessTreeKillGate } from './own-chromium-tree-kill-guard'
import { readTerminalPs } from './terminal-process-rows'

export function installMainProcessTreeHooks(): void {
  installMainProcessTreeKillGate()
  if (process.platform !== 'darwin') {
    return
  }
  // A direct ps spawn after SIGKILL can block the main thread under memory pressure.
  // A wedged entry can stay alive without ever advertising readiness. No request is sent before ready.
  function startProbeWorker(): ReturnType<typeof createChildProcessWorker> {
    const thread = createChildProcessWorker()
    const startup = setTimeout(() => {
      worker = null
      thread.once('exit', () => {
        worker = new WorkerThreadChildProcessHost(startProbeWorker)
      })
      void thread.terminate().catch(() => {})
    }, IDLE_TEARDOWN_MS)
    unrefTimer(startup)
    const startedOrExited = (): void => clearTimeout(startup)
    thread.once('message', startedOrExited)
    thread.once('exit', startedOrExited)
    return thread
  }
  let worker: WorkerThreadChildProcessHost | null = new WorkerThreadChildProcessHost(
    startProbeWorker
  )
  let waitReady: ReturnType<typeof createSettleNotifier<boolean>> | undefined
  setPosixProcessTableReader((args, timeoutMs, maxOutputBytes) =>
    withTimeout(
      readTerminalPs(args, timeoutMs, {
        deadline: monotonicNow() + timeoutMs,
        maxOutputBytes,
        async prepareLaunch(deadline) {
          // The shared worker may itself be blocked launching an unrelated process.
          const host = worker
          if (!host) {
            return null
          }
          waitReady ??= createSettleNotifier(
            whenSpawnWorkerReady(host).finally(() => {
              waitReady = undefined
            })
          )
          if ((await waitReady(deadline)) === DEADLINE_PASSED || worker !== host) {
            return null
          }
          return (spec, capture) => launchPlainProcessSpecOnPosixWorker(spec, capture, host)
        }
      }),
      timeoutMs,
      null
    )
  )
}
